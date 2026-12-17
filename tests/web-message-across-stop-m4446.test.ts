/**
 * M-4446 (traced in M-4445): /ui/send answers 200 once the daemon holds the message in its paste queue. A stop while the
 * agent was still starting (or sat at a prompt) cancelled it there: no outbox row, the next start never sent it, the
 * receipt only turned uncertain, and in web-only mode nobody was told.
 *
 * - the stop fence keeps each person's message not yet at its paste as an unwritten record; the next daemon sends it
 *   exactly once (the record goes in the paste's own tick, so a crash after the paste cannot send it twice);
 * - one that cannot be carried (the record cannot be written, or it was stopped again before each send) is marked ❌
 *   and its person told — a web-only message too;
 * - a person's Cancel still drops (nothing kept), a message already at its paste is not kept, agents' and durable
 *   messages keep their own owners;
 * - the update idle check counts a queued paste as busy, even at a prompt (phase "waiting").
 *
 * Real Daemon with a stub tmux serving Claude 2.1.293 captures; scratch dirs. Nothing starts a CLI, a fleet or a tmux server.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EventEmitter } from "node:events";
import { Daemon } from "../src/daemon.js";
import { ClaudeCodeBackend } from "../src/backend/claude-code.js";
import { consumedWatches, type ConsumedWatchTarget } from "../src/delivery-consumed-watch.js";
import { QUEUED_HANDOFF_MAX_REDELIVERIES, QueuedHandoffStore, type QueuedHandoff } from "../src/queued-handoffs.js";
import { InstanceLifecycle, type IncidentEventSource, type LifecycleContext } from "../src/instance-lifecycle.js";
import { barrierIdle, type BarrierAgent, type BarrierSnapshot } from "../src/update-quiescence.js";
import { t } from "../src/locale.js";
import { FleetManager } from "../src/fleet-manager.js";

const FIX = join(__dirname, "fixtures");
const pane = (name: string) => readFileSync(join(FIX, `claude-2.1.293-${name}.pane.txt`), "utf8");
const BUSY_EMPTY = pane("busy-empty");
const BUSY_PASTED = pane("long-busy-pasted");
const BUSY_QUEUED = pane("long-busy-queued");

const roots: string[] = [];
const scratch = () => { const r = mkdtempSync(join(tmpdir(), "agend-4446-")); roots.push(r); return r; };
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); consumedWatches.stopAll(); for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });
const logger = { info() {}, warn() {}, error() {}, debug() {}, child() { return this; } } as any;

interface Screen { pasted: boolean; enters: number }
const busyScreen = (s: Screen) => (!s.pasted ? BUSY_EMPTY : s.enters === 0 ? BUSY_PASTED : BUSY_QUEUED);

/** One daemon (one process generation) of the instance under `root`. `ready`: the CLI is up; otherwise still starting. */
function daemonOf(root: string, opts: { ready: boolean; transcript?: string | null }) {
  const instanceDir = join(root, "instances", "worker");
  mkdirSync(instanceDir, { recursive: true });
  writeFileSync(join(instanceDir, "window-id"), "@worker");
  const s: Screen = { pasted: false, enters: 0 };
  const control = {
    getObservationResetAt: () => 0, getLastOutputAt: () => undefined, isIdle: () => false, hasOutputSince: () => true,
    waitUntilIdle: vi.fn(async () => true),
  };
  const backend = new ClaudeCodeBackend(instanceDir);
  const daemon: any = new Daemon("worker", {
    working_directory: root, log_level: "error", backend: "claude-code",
    restart_policy: { max_retries: 10, backoff: "exponential", reset_after: 300 },
    context_guardian: { max_age_hours: 4, grace_period_ms: 600_000 },
  }, instanceDir, false, backend as any, control as any, logger);
  const pastes: string[] = [];
  const tmux = {
    capturePane: vi.fn(async () => busyScreen(s)),
    capturePaneWithHistory: vi.fn(async () => busyScreen(s)),
    pasteBuffer: vi.fn(async (text: string) => { pastes.push(text); s.pasted = true; return true; }),
    sendSpecialKey: vi.fn(async (key: string) => { if (key === "Enter") s.enters++; return true; }),
    getLastPasteError: vi.fn(), isLastPasteFailureRecoverable: vi.fn(() => true), getLastSendSpecialKeyError: vi.fn(),
    getWindowId: () => "@worker",
  };
  daemon.tmux = tmux;
  const transcript = opts.transcript === undefined ? "/scratch/t.jsonl" : opts.transcript;
  if (transcript !== null) daemon.transcriptMonitor = { reconciliationCheckpoint: async () => ({ path: transcript, offset: 0, sessionId: "s" }) };
  vi.spyOn(daemon, "wake").mockResolvedValue(undefined);
  vi.spyOn(daemon, "waitForInputTransientToClear").mockResolvedValue(true);
  // Up: a busy Claude takes it into its own queue. Starting: the pane does not read as a prompt yet ("unknown"), so the
  // delivery waits for it, holding the paste queue.
  vi.spyOn(daemon, "paneReadinessForDelivery").mockResolvedValue(opts.ready ? "busy" : "unknown");
  vi.spyOn(daemon, "probeBlockingDialog").mockResolvedValue({ state: "clear" });
  // Still starting: the prompt never comes before the stop (the wait ends false when the stop fences it).
  let releaseStart: (v: boolean) => void = () => {};
  const startWait = new Promise<boolean>(r => { releaseStart = r; });
  vi.spyOn(daemon, "waitForPaneReadyForDelivery").mockImplementation(async () => (opts.ready ? true : startWait));
  const events: Array<[string, unknown]> = [];
  for (const e of ["message_confirmed", "message_failed", "human_messages_cancelled", "human_messages_unsent", "human_handoffs_unsettled"]) {
    daemon.on(e, (d: unknown) => events.push([e, d]));
  }
  return { daemon, tmux, pastes, instanceDir, events, store: new QueuedHandoffStore(instanceDir), releaseStart };
}

/** A web chat message in a web-only fleet: no platform chat, a web- message id. */
const webMeta = (over: Record<string, string> = {}) => ({
  user: "han", user_id: "web:han", chat_id: "", message_id: "web-1a2b3c", source: "web", ts: new Date().toISOString(), ...over,
});

async function settle(rounds = 10) { for (let i = 0; i < rounds; i++) await vi.advanceTimersByTimeAsync(1_000); }

/** Send while the agent starts, then stop it as Daemon.stop does first (the fence), and let the queue run out. */
async function sendWhileStartingThenStop(root: string, meta: Record<string, string>) {
  const a = daemonOf(root, { ready: false });
  a.daemon.pushChannelMessage("hello from the web", meta);
  await settle(3);
  expect(a.daemon.waitForPaneReadyForDelivery).toHaveBeenCalled();
  expect(a.daemon.hasQueuedPaste()).toBe(true);
  a.daemon.fenceDeliveryWritesForStop();
  a.releaseStart(false);
  await settle(3);
  return a;
}

describe("a person's web message held while the agent starts, across a stop and start", () => {
  it("is delivered exactly once by the next daemon, and nobody is told it was cancelled", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    vi.spyOn(consumedWatches, "start").mockImplementation((_t: ConsumedWatchTarget) => true);
    const root = scratch();
    const a = await sendWhileStartingThenStop(root, webMeta());
    expect(a.tmux.pasteBuffer).not.toHaveBeenCalled();
    expect(a.store.list()).toEqual([expect.objectContaining({ unwritten: true, content: "hello from the web", redeliveries: 0,
      holder: a.daemon.handoffHolder(), meta: expect.objectContaining({ message_id: "web-1a2b3c", source: "web" }) })]);
    expect(a.daemon.hasQueuedPaste()).toBe(false);
    await settle(2);
    expect(a.events).toEqual([]);                          // no ❌, no "cancelled" notice: it is still coming

    // The next start: the CLI comes up and reconciles what the gone one left.
    const b = daemonOf(root, { ready: true, transcript: null });
    const recordsAtPaste: QueuedHandoff[][] = [];
    b.tmux.pasteBuffer.mockImplementation(async (text: string) => { recordsAtPaste.push(b.store.list()); b.pastes.push(text); return true; });
    await b.daemon.reconcileQueuedHandoffs();
    await settle(10);
    expect(b.pastes).toHaveLength(1);
    expect(b.pastes[0]).toContain("hello from the web");
    expect(recordsAtPaste).toEqual([[]]);                  // gone in the paste's own tick: a crash in the paste cannot repeat it
    expect(b.store.list()).toEqual([]);
    // Another start (or a crash right after that paste) has nothing left to send.
    const c = daemonOf(root, { ready: true, transcript: null });
    await c.daemon.reconcileQueuedHandoffs();
    await settle(5);
    expect(c.pastes).toEqual([]);
    expect([...a.events, ...b.events, ...c.events].filter(([e]) => e !== "message_confirmed")).toEqual([]);
  });

  it("with a transcript to judge by, the redelivery's record moves onto it before the paste: a later CLI finds it taken, never pastes it again", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    vi.spyOn(consumedWatches, "start").mockImplementation((_t: ConsumedWatchTarget) => true);
    const root = scratch();
    await sendWhileStartingThenStop(root, webMeta({ verification_id: "hmsg-0b5f2a6e-1c2d-4e3f-8a9b-0c1d2e3f4a5b" }));
    const transcript = join(root, "t.jsonl");
    writeFileSync(transcript, "");
    const b = daemonOf(root, { ready: true, transcript });
    await b.daemon.reconcileQueuedHandoffs();
    await settle(10);
    expect(b.pastes).toHaveLength(1);
    const [record] = b.store.list();
    expect(record).toMatchObject({ path: transcript, holder: b.daemon.handoffHolder() });
    expect((record as QueuedHandoff).unwritten).toBeUndefined();
  });

  it("stopped again before it could be sent: kept again; past the redelivery limit it is not sent, and its person is told at once", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    const root = scratch();
    await sendWhileStartingThenStop(root, webMeta());
    // The next daemon starts sending it, and is stopped before the CLI was ready.
    const b = daemonOf(root, { ready: false });
    await b.daemon.reconcileQueuedHandoffs();
    await settle(3);
    b.daemon.fenceDeliveryWritesForStop();
    b.releaseStart(false);
    await settle(3);
    expect(b.pastes).toEqual([]);
    expect(b.store.list()).toEqual([expect.objectContaining({ unwritten: true, redeliveries: 1, holder: b.daemon.handoffHolder() })]);
    expect(b.events).toEqual([]);
    // At the limit: not sent again; ❌ and one notice, at once.
    const [kept] = b.store.list();
    b.store.put({ ...kept!, redeliveries: QUEUED_HANDOFF_MAX_REDELIVERIES });
    const c = daemonOf(root, { ready: true });
    await c.daemon.reconcileQueuedHandoffs();
    expect(c.events).toEqual([["human_messages_unsent", { messages: [{ chatId: "", messageId: "web-1a2b3c" }] }]]);
    await settle(3);
    expect(c.pastes).toEqual([]);
    expect(c.store.list()).toEqual([]);
  });

  it("Fable #5184 P2: a Discord message whose redelivery is stopped again is not told cancelled, and is sent once later", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    vi.spyOn(consumedWatches, "start").mockImplementation((_t: ConsumedWatchTarget) => true);
    const root = scratch();
    await sendWhileStartingThenStop(root, { user: "han", user_id: "1", chat_id: "chat", message_id: "m1", ts: new Date().toISOString() });
    const b = daemonOf(root, { ready: false });
    await b.daemon.reconcileQueuedHandoffs();
    await settle(3);
    b.daemon.fenceDeliveryWritesForStop();
    b.releaseStart(false);
    await settle(3);
    expect(b.events).toEqual([]);                          // no "⏹ Cancelled … send them again": it is still coming
    expect(b.store.list()).toEqual([expect.objectContaining({ unwritten: true, redeliveries: 1 })]);
    const c = daemonOf(root, { ready: true, transcript: null });
    await c.daemon.reconcileQueuedHandoffs();
    await settle(10);
    expect(c.pastes).toHaveLength(1);
    expect(c.events.filter(([e]) => e !== "message_confirmed")).toEqual([]);
  });

  it("Fable #5184 re-review: a redelivery whose paste failed (its record already gone) and then stopped is told ❌, never silent", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    vi.spyOn(consumedWatches, "start").mockImplementation((_t: ConsumedWatchTarget) => true);
    const root = scratch();
    await sendWhileStartingThenStop(root, { user: "han", user_id: "1", chat_id: "chat", message_id: "m1", ts: new Date().toISOString() });
    const b = daemonOf(root, { ready: true, transcript: null });
    b.tmux.pasteBuffer.mockImplementation(async () => { setTimeout(() => b.daemon.fenceDeliveryWritesForStop(), 10); return false; });
    // The failed paste goes through window recovery, which asks the real tmux (paneHost.listWindows): stubbed, so the
    // outcome never depends on how long a real process takes under load (post-merge CI, d938797a).
    vi.spyOn(b.daemon, "recoverWindow").mockResolvedValue(undefined);
    await b.daemon.reconcileQueuedHandoffs();
    await settle(10);
    expect(b.store.list()).toEqual([]);                    // removed at the paste attempt: nothing left to send later
    expect(b.events).toEqual([["human_messages_cancelled", { messages: [{ chatId: "chat", messageId: "m1" }] }]]);
    const c = daemonOf(root, { ready: true, transcript: null });
    await c.daemon.reconcileQueuedHandoffs();
    await settle(5);
    expect(c.pastes).toEqual([]);
  });

  it("a record that cannot be written at the stop: its person is told at once (web-only too), never as a cancel", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    const a = daemonOf(scratch(), { ready: false });
    a.daemon.pushChannelMessage("hello from the web", webMeta());
    await settle(3);
    vi.spyOn(QueuedHandoffStore.prototype, "put").mockImplementation(() => { throw new Error("disk full"); });
    a.daemon.fenceDeliveryWritesForStop();
    expect(a.events).toEqual([["human_messages_unsent", { messages: [{ chatId: "", messageId: "web-1a2b3c" }] }]]);
    a.releaseStart(false);
    await settle(3);
    expect(a.events).toHaveLength(1);
    expect(a.pastes).toEqual([]);
  });

  it("a Discord message held the same way is kept, and not told cancelled (❌) either", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    const a = await sendWhileStartingThenStop(scratch(), { user: "han", user_id: "1", chat_id: "chat", message_id: "m1", ts: new Date().toISOString() });
    await settle(3);
    expect(a.store.list()).toEqual([expect.objectContaining({ unwritten: true, meta: expect.objectContaining({ chat_id: "chat", message_id: "m1" }) })]);
    expect(a.events).toEqual([]);
  });

  it.each(["the transcript checkpoint", "the tmux-mode look"])("a stop that lands in %s before the paste: kept, and this process writes nothing (sent once, by the next)", async (where) => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    vi.spyOn(consumedWatches, "start").mockImplementation((_t: ConsumedWatchTarget) => true);
    const root = scratch();
    const a = daemonOf(root, { ready: true });
    // A marked message's transcript checkpoint, and the tmux-mode look (the very last await before the paste).
    if (where === "the transcript checkpoint") {
      a.daemon.transcriptMonitor = { reconciliationCheckpoint: async () => { a.daemon.fenceDeliveryWritesForStop(); return { path: "/scratch/t.jsonl", offset: 0, sessionId: "s" }; } };
    } else {
      vi.spyOn(a.daemon, "paneInTmuxMode").mockImplementation(async () => { a.daemon.fenceDeliveryWritesForStop(); return false; });
    }
    a.daemon.pushChannelMessage("hello from the web", webMeta({ verification_id: "hmsg-0b5f2a6e-1c2d-4e3f-8a9b-0c1d2e3f4a5b" }));
    await settle(5);
    expect(a.pastes).toEqual([]);
    expect(a.store.list()).toEqual([expect.objectContaining({ unwritten: true, content: "hello from the web" })]);
    const b = daemonOf(root, { ready: true, transcript: null });
    await b.daemon.reconcileQueuedHandoffs();
    await settle(10);
    expect(b.pastes).toHaveLength(1);
  });

  it("a message that arrives after the stop fenced writes is kept too", async () => {
    const a = daemonOf(scratch(), { ready: false });
    a.daemon.fenceDeliveryWritesForStop();
    a.daemon.pushChannelMessage("late", webMeta({ message_id: "web-late" }), undefined, a.daemon.deliveryEpoch - 1);
    expect(a.store.list()).toEqual([expect.objectContaining({ unwritten: true, content: "late" })]);
    expect(a.events).toEqual([]);
  });
});

describe("Fable #5184 round 3: the redelivery's own guards", () => {
  it("compare-and-set: two reconciliations holding the same stale record send it once", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    const root = scratch();
    await sendWhileStartingThenStop(root, webMeta());
    const b = daemonOf(root, { ready: true });
    const push = vi.spyOn(b.daemon, "pushChannelMessage").mockImplementation(() => {});
    const [stale] = b.store.list();
    const holder = b.daemon.handoffHolder(), epoch = b.daemon.deliveryEpoch;
    expect(b.daemon.redeliverUnwritten(stale, holder, epoch)).toBe("redelivered");
    expect(b.daemon.redeliverUnwritten(stale, holder, epoch)).toBe("skipped");   // the record moved on (redeliveries 1)
    expect(push).toHaveBeenCalledTimes(1);
  });

  it("a message sent with a verified receipt is redelivered without its receipt binding", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    const root = scratch();
    const bound = { human_receipt_id: "0b5f2a6e-1c2d-4e3f-8a9b-0c1d2e3f4a5b", human_owner_key: "k", human_daemon_owner: "o",
      human_wire_sha256: "a".repeat(64), human_prepare_token: "p", verification_id: "hmsg-0b5f2a6e-1c2d-4e3f-8a9b-0c1d2e3f4a5b" };
    await sendWhileStartingThenStop(root, webMeta(bound));
    const b = daemonOf(root, { ready: true });
    const push = vi.spyOn(b.daemon, "pushChannelMessage").mockImplementation(() => {});
    await b.daemon.reconcileQueuedHandoffs();
    expect(push).toHaveBeenCalledTimes(1);
    const pushed = push.mock.calls[0]![1] as Record<string, string>;
    for (const k of ["human_receipt_id", "human_owner_key", "human_daemon_owner", "human_wire_sha256", "human_prepare_token"]) expect(pushed).not.toHaveProperty(k);
    expect(pushed).toMatchObject({ verification_id: bound.verification_id, message_id: "web-1a2b3c", handoff_redeliveries: "1" });
  });

  it("an unreadable store tells the person: a stopped redelivery whose record cannot be read is ❌, not kept quiet", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    const root = scratch();
    await sendWhileStartingThenStop(root, { user: "han", user_id: "1", chat_id: "chat", message_id: "m1", ts: new Date().toISOString() });
    const b = daemonOf(root, { ready: false });
    await b.daemon.reconcileQueuedHandoffs();
    await settle(3);
    b.daemon.fenceDeliveryWritesForStop();
    vi.spyOn(QueuedHandoffStore.prototype, "get").mockImplementation(() => { throw new Error("unreadable"); });
    b.releaseStart(false);
    await settle(3);
    expect(b.events).toEqual([["human_messages_cancelled", { messages: [{ chatId: "chat", messageId: "m1" }] }]]);
  });
});

describe("the fleet's update snapshot", () => {
  it("an agent whose daemon holds a queued paste is busy, at a prompt too", () => {
    let queued = true;
    const fm: any = Object.assign(Object.create(FleetManager.prototype), {
      fleetConfig: { instances: { w: {} } }, queueWorkers: new Map(),
      lifecycle: { wakeInFlight: () => false, daemons: new Map([["w", { hasQueuedPaste: () => queued, getProcessStatus: () => "running" }]]) },
      restartsInFlight: new Set(), stopsInFlight: new Set(), handOffsInFlight: new Set(), ipcConnectInFlight: new Set(), ipcReconnectInFlight: new Set(),
      webChannelEchoTails: new Map(), startupComplete: true, shuttingDown: false, deliveryPumpRunning: false, activeDurableTargets: new Set(),
      deliveryOutbox: null, scheduler: null, reconcileInFlight: null, topicCleanupInFlight: null,
      getInstanceStatus: () => "running", getInstanceExecutionState: () => "idle", getInstanceInteraction: () => ({ phase: "waiting" }),
      hasPendingIdleGatedDelivery: () => false,
    });
    expect(fm.updateBarrierSnapshot().agents[0].pasteQueued).toBe(true);
    expect(barrierIdle(fm.updateBarrierSnapshot())).toBe(false);
    queued = false;
    expect(barrierIdle(fm.updateBarrierSnapshot())).toBe(true);
  });
});

describe("controls: what a stop does not keep", () => {
  it("a person's Cancel drops it as before (❌ cancelled), and nothing is kept for a later start", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    const a = daemonOf(scratch(), { ready: false });
    a.daemon.pushChannelMessage("hello", { user: "han", user_id: "1", chat_id: "chat", message_id: "m1", ts: new Date().toISOString() });
    await settle(3);
    a.daemon.clearPendingDeliveries();
    a.releaseStart(false);
    await settle(3);
    expect(a.store.list()).toEqual([]);
    expect(a.events).toEqual([["human_messages_cancelled", { messages: [{ chatId: "chat", messageId: "m1" }] }]]);
  });

  it("a message already at its paste when the stop comes is not kept (it may be in the pane)", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    vi.spyOn(consumedWatches, "start").mockImplementation((_t: ConsumedWatchTarget) => true);
    const a = daemonOf(scratch(), { ready: true, transcript: null });
    let stopNow = false;
    a.tmux.pasteBuffer.mockImplementation(async (text: string) => {
      a.pastes.push(text);
      if (!stopNow) { stopNow = true; a.daemon.fenceDeliveryWritesForStop(); }   // the stop lands during the paste
      return true;
    });
    a.daemon.pushChannelMessage("hello from the web", webMeta());
    await settle(10);
    expect(a.pastes).toHaveLength(1);
    expect(a.store.list().filter(e => e.unwritten)).toEqual([]);
  });

  it.each([
    ["a /raw paste", "/raw ls", { user: "han", user_id: "1", chat_id: "chat", message_id: "m1" }],
    ["a message with nowhere to tell its person (an AI app's)", "hello", { user: "han", user_id: "1", chat_id: "chat", message_id: "m1", source: "app" }],
    ["a message with no message id", "hello", { user: "han", user_id: "1", chat_id: "chat" }],
  ] as Array<[string, string, Record<string, string>]>)("%s arriving at a stopping daemon is not kept", (_name, content, meta) => {
    const a = daemonOf(scratch(), { ready: false });
    a.daemon.fenceDeliveryWritesForStop();
    a.daemon.pushChannelMessage(content, meta, undefined, a.daemon.deliveryEpoch - 1);
    expect(a.store.list()).toEqual([]);
  });

  it("an agent's message and a durable row are not kept (the sender and the outbox own them)", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    const a = daemonOf(scratch(), { ready: false });
    a.daemon.pushChannelMessage("from lead", { user: "instance:lead", from_instance: "lead", chat_id: "", message_id: "x1", correlation_id: "c1" });
    a.daemon.pushChannelMessage("durable", { ...webMeta({ message_id: "web-d" }), delivery_id: "d-1", delivery_attempt: "1" });
    await settle(3);
    a.daemon.fenceDeliveryWritesForStop();
    a.releaseStart(false);
    await settle(3);
    expect(a.store.list()).toEqual([]);
  });
});

describe("the fleet side of human_messages_unsent", () => {
  it("marks each message ❌ and posts ONE notice in the agent's chat (a web-only fleet's Notice)", () => {
    const statuses: unknown[][] = [];
    const notices: string[] = [];
    const ctx = {
      logger: { info() {}, warn() {}, error() {}, debug() {} },
      eventLog: null,
      finishDeliveryStatus: (...a: unknown[]) => { statuses.push(a); },
      reactMessageStatus: () => { throw new Error("finishDeliveryStatus is the path"); },
      notifyInstanceTopic: (_name: string, text: string) => { notices.push(text); return true; },
    } as unknown as LifecycleContext;
    const daemon = new EventEmitter() as unknown as IncidentEventSource & EventEmitter;
    new InstanceLifecycle(ctx).attachDeliveryStatusHandlers("worker", daemon);
    daemon.emit("human_messages_unsent", { messages: [{ chatId: "", messageId: "web-1a2b3c" }] });
    expect(statuses).toEqual([["worker", "", "web-1a2b3c", "failed", undefined]]);
    expect(notices).toEqual([t("delivery.unsent_after_stop", 1, "worker")]);
    daemon.emit("human_messages_unsent", { messages: [] });
    expect(notices).toHaveLength(1);
  });
});

describe("the update idle check", () => {
  const snap = (agent: Partial<BarrierAgent>): BarrierSnapshot => ({
    pin: false, inPause: false, startupComplete: true, shuttingDown: false, reconcileInFlight: false, anotherClaim: false,
    scheduleInRun: false, outboxInFlight: false, pending: [],
    agents: [{ process: "running", execution: "idle", ...agent }],
  });
  it("a queued paste is busy — at a prompt (phase waiting) too; without one, as before", () => {
    expect(barrierIdle(snap({ phase: "waiting" }))).toBe(true);
    expect(barrierIdle(snap({}))).toBe(true);
    expect(barrierIdle(snap({ phase: "waiting", pasteQueued: true }))).toBe(false);
    expect(barrierIdle(snap({ pasteQueued: true }))).toBe(false);
  });
});
