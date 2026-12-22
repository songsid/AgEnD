/**
 * M-5142 (Fable's #5738 follow-up): a person's message a stop kept before it was ever written (M-4446) is sent by the
 * next CLI, but its receipt was left as the gone CLI left it (uncertain): the redelivery carried no binding. Now the
 * next daemon asks for a fresh preparation of the same receipt, bound at its own final write, so that write settles the
 * receipt once. Nothing else moves a receipt: delivered stays delivered, a binding another writer holds is not taken,
 * another manager boot's receipt is not taken.
 *
 * Real Daemon with a stub tmux serving Claude 2.1.293 captures, a real outbox and a bare FleetManager; scratch dirs.
 * Nothing starts a CLI, a fleet or a tmux server.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Daemon } from "../src/daemon.js";
import { ClaudeCodeBackend } from "../src/backend/claude-code.js";
import { consumedWatches, type ConsumedWatchTarget } from "../src/delivery-consumed-watch.js";
import { QueuedHandoffStore, type QueuedHandoff } from "../src/queued-handoffs.js";
import { DeliveryOutbox } from "../src/delivery-outbox.js";
import { FleetManager } from "../src/fleet-manager.js";
import { InstanceLifecycle, type LifecycleContext } from "../src/instance-lifecycle.js";
import { humanBodyHash, prepareDeliveryWire, webHumanOrigin } from "../src/human-delivery-receipts.js";

const FIX = join(__dirname, "fixtures");
const pane = (name: string) => readFileSync(join(FIX, `claude-2.1.293-${name}.pane.txt`), "utf8");
const BUSY_EMPTY = pane("busy-empty");
const BUSY_PASTED = pane("long-busy-pasted");
const BUSY_QUEUED = pane("long-busy-queued");

const roots: string[] = [], boxes: DeliveryOutbox[] = [];
const scratch = () => { const r = mkdtempSync(join(tmpdir(), "agend-5142-")); roots.push(r); return r; };
afterEach(() => {
  vi.restoreAllMocks(); vi.useRealTimers(); consumedWatches.stopAll();
  for (const b of boxes.splice(0)) if (b.isOpen) b.close();
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});
const logger = { info() {}, warn() {}, error() {}, debug() {}, child() { return this; } } as any;

interface Screen { pasted: boolean; enters: number }
const busyScreen = (s: Screen) => (!s.pasted ? BUSY_EMPTY : s.enters === 0 ? BUSY_PASTED : BUSY_QUEUED);

/** One daemon (one process generation) of the instance under `root`, as in web-message-across-stop-m4446. */
function daemonOf(root: string, opts: { ready: boolean }) {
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
  daemon.tmux = {
    capturePane: vi.fn(async () => busyScreen(s)),
    capturePaneWithHistory: vi.fn(async () => busyScreen(s)),
    pasteBuffer: vi.fn(async (text: string) => { pastes.push(text); s.pasted = true; return true; }),
    sendSpecialKey: vi.fn(async (key: string) => { if (key === "Enter") s.enters++; return true; }),
    getLastPasteError: vi.fn(), isLastPasteFailureRecoverable: vi.fn(() => true), getLastSendSpecialKeyError: vi.fn(),
    getWindowId: () => "@worker",
  };
  vi.spyOn(daemon, "wake").mockResolvedValue(undefined);
  vi.spyOn(daemon, "waitForInputTransientToClear").mockResolvedValue(true);
  vi.spyOn(daemon, "paneReadinessForDelivery").mockResolvedValue(opts.ready ? "busy" : "unknown");
  vi.spyOn(daemon, "probeBlockingDialog").mockResolvedValue({ state: "clear" });
  let releaseStart: (v: boolean) => void = () => {};
  const startWait = new Promise<boolean>(r => { releaseStart = r; });
  vi.spyOn(daemon, "waitForPaneReadyForDelivery").mockImplementation(async () => (opts.ready ? true : startWait));
  const events: Array<[string, unknown]> = [];
  for (const e of ["message_failed", "human_messages_cancelled", "human_messages_unsent", "human_receipt_result"]) {
    daemon.on(e, (d: unknown) => events.push([e, d]));
  }
  return { daemon, pastes, events, store: new QueuedHandoffStore(instanceDir), releaseStart };
}

/** Delivered messages counted for the usage report: once per receipt that reached delivered. */
const deliveredCount = (box: DeliveryOutbox) => ((box as any).db.prepare("SELECT COALESCE(SUM(count),0) n FROM usage_message_hours").get() as { n: number }).n;

async function settle(rounds = 10) { for (let i = 0; i < rounds; i++) await vi.advanceTimersByTimeAsync(1_000); }

/** A bare FleetManager owning a real outbox: the receipt's admission, binding and settlement are the product's own. */
function fleetOf(root: string, boot = "boot-1") {
  const box = new DeliveryOutbox(join(root, "outbox.db"), boot); boxes.push(box);
  const m: any = Object.create(FleetManager.prototype);
  const daemons = new Map<string, unknown>();
  Object.assign(m, { managerBootId: boot, deliveryOutbox: box, logger, shuttingDown: false,
    lifecycle: { daemons, epochOf: () => 1 }, getDeliveryEpoch: () => 0 });
  /** The daemon the fleet holds for "worker" now, and its lifecycle hook (instance-lifecycle.ts wires the same). */
  const adopt = (daemon: any) => {
    daemons.set("worker", daemon);
    // The stub pane has no launch identity: the daemon-side owner is this process generation's own fixed value.
    vi.spyOn(daemon, "captureHumanReceiptOwner").mockImplementation(() => daemon.deliveryWritesStopping ? null : `owner-of-${daemon.handoffHolder()}`);
    daemon.humanReceiptRedelivery = (request: any) => m.prepareHumanReceiptRedelivery("worker", daemon, request);
  };
  const receipt = (body: string) => box.createHumanReceipt({ targetInstance: "worker", originalBody: body,
    origin: webHumanOrigin(false), inputKind: "fleet_inbound", managerBootId: boot });
  return { m, box, adopt, receipt };
}

const webMeta = (over: Record<string, string> = {}) => ({
  user: "han", user_id: "web:han", chat_id: "", message_id: "web-5142", source: "web", ts: new Date().toISOString(), ...over,
});

/** Admitted as the fleet admits a person's message (bindHumanReceiptPayload), held while the agent starts, then fenced. */
async function heldThenStopped(root: string, f: ReturnType<typeof fleetOf>, body: string) {
  const row = f.receipt(body);
  const a = daemonOf(root, { ready: false }); f.adopt(a.daemon);
  const payload = f.m.bindHumanReceiptPayload("worker", { type: "fleet_inbound", content: body,
    meta: webMeta({ human_receipt_id: row.receipt_id, verification_id: row.message_id }) });
  expect(payload.meta.human_prepare_token).toEqual(expect.any(String));
  a.daemon.pushChannelMessage(body, payload.meta);
  await settle(3);
  expect(a.daemon.hasQueuedPaste()).toBe(true);
  a.daemon.fenceDeliveryWritesForStop();
  a.releaseStart(false);
  await settle(3);
  return { a, row };
}

describe("a kept, never-written message's receipt, across a stop and start", () => {
  it("is settled delivered by the next CLI's own write, once; a later start sends nothing and moves nothing", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    vi.spyOn(consumedWatches, "start").mockImplementation((_t: ConsumedWatchTarget) => true);
    const root = scratch(), f = fleetOf(root);
    const { a, row } = await heldThenStopped(root, f, "please deploy");
    expect(a.pastes).toEqual([]);
    expect(f.box.getHumanReceipt(row.receipt_id)).toMatchObject({ state: "uncertain", owner_key: null });   // what the gone CLI left

    const b = daemonOf(root, { ready: true }); f.adopt(b.daemon);
    await b.daemon.reconcileQueuedHandoffs();
    await settle(10);
    expect(b.pastes).toHaveLength(1);
    expect(b.pastes[0]).toContain("please deploy");
    expect(b.pastes[0]).toContain(row.message_id);
    // That write was prepared as a person's receipt write: the receipt moved to this CLI, bound to the very bytes pasted.
    const bound = f.box.getHumanReceipt(row.receipt_id)!;
    expect(bound.owner_key).toContain(`owner-of-${b.daemon.handoffHolder()}`);
    expect(bound.wire_sha256).toBe(humanBodyHash(prepareDeliveryWire(b.pastes[0]!)));
    const results = b.events.filter(([e]) => e === "human_receipt_result").map(([, d]) => d as any);
    expect(results).toEqual([expect.objectContaining({ receipt_id: row.receipt_id, owner_key: bound.owner_key })]);
    // This stub pane gives the CLI no evidence to prove it took the text, so that write reports nothing positive (as a
    // first send to it would). The proof such evidence produces, for exactly this binding, settles it — once.
    const proof = { tag: "unique-id-pane", mode: "native_queue_handoff", receipt_id: row.receipt_id, verification_id: row.message_id,
      owner_key: bound.owner_key, wire_sha256: bound.wire_sha256 };
    b.daemon.emit("human_receipt_result", { receipt_id: row.receipt_id, owner_key: bound.owner_key, proof });
    const after = f.box.getHumanReceipt(row.receipt_id)!;
    expect(after).toMatchObject({ state: "delivered", owner_key: bound.owner_key, proof_mode: "native_queue_handoff" });
    b.daemon.emit("human_receipt_result", { receipt_id: row.receipt_id, owner_key: bound.owner_key, proof });
    expect(f.box.getHumanReceipt(row.receipt_id)).toEqual(after);
    expect(deliveredCount(f.box)).toBe(1);

    const c = daemonOf(root, { ready: true }); f.adopt(c.daemon);
    await c.daemon.reconcileQueuedHandoffs();
    await settle(5);
    expect(c.pastes).toEqual([]);
    expect(f.box.getHumanReceipt(row.receipt_id)).toEqual(after);
    expect([...a.events, ...b.events, ...c.events].filter(([e]) => e !== "human_receipt_result")).toEqual([]);
  });

  it("without the fleet's hook (or with no owner now) it is sent as before: once, without a binding, its receipt untouched", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    vi.spyOn(consumedWatches, "start").mockImplementation((_t: ConsumedWatchTarget) => true);
    const root = scratch(), f = fleetOf(root);
    const { row } = await heldThenStopped(root, f, "no hook");
    const b = daemonOf(root, { ready: true }); f.adopt(b.daemon);
    vi.spyOn(f.m, "humanReceiptOwner").mockReturnValue(null);
    const push = vi.spyOn(b.daemon, "pushChannelMessage");
    await b.daemon.reconcileQueuedHandoffs();
    await settle(10);
    expect(b.pastes).toHaveLength(1);
    const pushed = push.mock.calls[0]![1] as Record<string, string>;
    for (const k of ["human_receipt_id", "human_owner_key", "human_prepare_token", "human_receipt_rebind_from"]) expect(pushed).not.toHaveProperty(k);
    expect(f.box.getHumanReceipt(row.receipt_id)).toMatchObject({ state: "uncertain", owner_key: null });
  });

  it("asks for the same receipt, never with the gone CLI's token, binding or dialect", () => {
    const root = scratch();
    const store = new QueuedHandoffStore((() => { const d = join(root, "instances", "worker"); mkdirSync(d, { recursive: true }); return d; })());
    const b = daemonOf(root, { ready: true });
    const asked: any[] = [];
    b.daemon.humanReceiptRedelivery = (request: any) => { asked.push(request); return "fresh-token"; };
    const push = vi.spyOn(b.daemon, "pushChannelMessage").mockImplementation(() => {});
    const id = "0b5f2a6e-1c2d-4e3f-8a9b-0c1d2e3f4a5b";
    const entry = { id: "kept-1", unwritten: true, marker: "", backend: "claude-code", content: "hi", holder: "gone", createdAt: Date.now(), redeliveries: 0,
      meta: webMeta({ human_receipt_id: id, verification_id: `hmsg-${id}`, human_owner_key: "owner-A", human_daemon_owner: "o", human_wire_sha256: "a".repeat(64),
        human_prepare_token: "old", human_wire_dialect: "compact" }) } as QueuedHandoff;
    store.put(entry);
    expect(b.daemon.redeliverUnwritten(entry, b.daemon.handoffHolder(), b.daemon.deliveryEpoch)).toBe("redelivered");
    expect(asked).toEqual([{ receiptId: id, content: "hi", meta: expect.objectContaining({ human_receipt_id: id, verification_id: `hmsg-${id}`, handoff_redelivery: "kept-1" }) }]);
    for (const k of ["human_owner_key", "human_daemon_owner", "human_wire_sha256", "human_prepare_token", "human_wire_dialect"]) expect(asked[0].meta).not.toHaveProperty(k);
    const pushed = push.mock.calls[0]![1] as Record<string, string>;
    expect(pushed).toMatchObject({ human_receipt_id: id, human_prepare_token: "fresh-token", handoff_redelivery: "kept-1" });
    for (const k of ["human_owner_key", "human_daemon_owner", "human_wire_sha256", "human_wire_dialect"]) expect(pushed).not.toHaveProperty(k);
  });

  it("Prism #5761 P1: the outbox reopened under another manager boot — no preparation, sent once as before, receipt untouched", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    vi.spyOn(consumedWatches, "start").mockImplementation((_t: ConsumedWatchTarget) => true);
    const root = scratch(), f1 = fleetOf(root, "boot-1");
    const { row } = await heldThenStopped(root, f1, "across a fleet restart");
    f1.box.close();
    const f2 = fleetOf(root, "boot-2");
    const b = daemonOf(root, { ready: true }); f2.adopt(b.daemon);
    const register = vi.spyOn(b.daemon, "registerHumanReceiptPreparation");
    await b.daemon.reconcileQueuedHandoffs();
    await settle(10);
    expect(register).not.toHaveBeenCalled();                    // refused before any token: the write cannot fail on it
    expect(b.pastes).toHaveLength(1);
    expect(b.pastes[0]).toContain("across a fleet restart");
    expect(b.events).toEqual([]);                               // no message_failed, no receipt result
    expect(f2.box.getHumanReceipt(row.receipt_id)).toMatchObject({ state: "uncertain", owner_key: null, manager_boot_id: "boot-1" });
  });

  it("Prism #5761 P1: bound by one CLI that then stopped before its paste, the next CLI still sends it once and settles it", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    vi.spyOn(consumedWatches, "start").mockImplementation((_t: ConsumedWatchTarget) => true);
    const root = scratch(), f = fleetOf(root);
    const { a, row } = await heldThenStopped(root, f, "stopped twice");
    // B binds the receipt, and its stop comes right after that preparation, before any paste.
    const b = daemonOf(root, { ready: true }); f.adopt(b.daemon);
    const prepare = b.daemon.prepareHumanReceiptWrite.bind(b.daemon);
    vi.spyOn(b.daemon, "prepareHumanReceiptWrite").mockImplementation((meta: any, fallback: any) => {
      const wire = prepare(meta, fallback);
      queueMicrotask(() => b.daemon.fenceDeliveryWritesForStop());
      return wire;
    });
    await b.daemon.reconcileQueuedHandoffs();
    await settle(10);
    expect(b.pastes).toEqual([]);
    expect(f.box.getHumanReceipt(row.receipt_id)!.owner_key).toContain(`owner-of-${b.daemon.handoffHolder()}`);
    expect(b.store.list()).toEqual([expect.objectContaining({ unwritten: true, content: "stopped twice" })]);   // still on file: never pasted

    const c = daemonOf(root, { ready: true }); f.adopt(c.daemon);
    await c.daemon.reconcileQueuedHandoffs();
    await settle(10);
    expect(c.pastes).toHaveLength(1);
    const bound = f.box.getHumanReceipt(row.receipt_id)!;
    expect(bound.owner_key).toContain(`owner-of-${c.daemon.handoffHolder()}`);
    expect(bound.wire_sha256).toBe(humanBodyHash(prepareDeliveryWire(c.pastes[0]!)));
    expect([...a.events, ...b.events, ...c.events].filter(([e]) => e === "message_failed" || e === "human_messages_unsent")).toEqual([]);
    const proof = { tag: "unique-id-pane", mode: "native_queue_handoff", receipt_id: row.receipt_id, verification_id: row.message_id,
      owner_key: bound.owner_key, wire_sha256: bound.wire_sha256 };
    c.daemon.emit("human_receipt_result", { receipt_id: row.receipt_id, owner_key: bound.owner_key, proof });
    expect(f.box.getHumanReceipt(row.receipt_id)).toMatchObject({ state: "delivered", owner_key: bound.owner_key });
    // B's late result (its owner no longer holds the receipt) is refused.
    b.daemon.emit("human_receipt_result", { receipt_id: row.receipt_id, owner_key: `x`, proof: null });
    expect(f.box.getHumanReceipt(row.receipt_id)!.state).toBe("delivered");
    expect(deliveredCount(f.box)).toBe(1);
  });
});

describe("rebindUnwrittenHumanReceipt: the only way a receipt moves to another writer", () => {
  const fresh = () => { const root = scratch(), f = fleetOf(root); return { f, row: f.receipt("move me") }; };

  it("moves from no binding or an earlier writer's; the new write then settles it once", () => {
    const { f, row } = fresh();
    f.box.bindHumanReceipt(row.receipt_id, "worker", "owner-A", "wire A", "boot-1");
    const moved = f.box.rebindUnwrittenHumanReceipt(row.receipt_id, "worker", "owner-B", "wire B", "boot-1");
    expect(moved).toMatchObject({ owner_key: "owner-B", wire_body: "wire B" });
    // The earlier writer's late settlement no longer owns it.
    expect(f.box.settleHumanReceipt(row.receipt_id, "worker", "owner-A", null, "owner-A")).toBe(false);
    const proof = { tag: "unique-id-pane", mode: "idle_submit", receipt_id: row.receipt_id, verification_id: row.message_id,
      owner_key: "owner-B", wire_sha256: moved.wire_sha256 };
    expect(f.box.settleHumanReceipt(row.receipt_id, "worker", "owner-B", proof, "owner-B")).toBe(true);
    expect(f.box.settleHumanReceipt(row.receipt_id, "worker", "owner-B", proof, "owner-B")).toBe(false);
    expect(f.box.getHumanReceipt(row.receipt_id)).toMatchObject({ state: "delivered", owner_key: "owner-B" });
  });

  it("never moves a delivered receipt, another boot's receipt, another target's, or a native exec owner's", () => {
    const { f, row } = fresh();
    f.box.bindHumanReceipt(row.receipt_id, "worker", "owner-A", "wire A", "boot-1");
    const proof = { tag: "unique-id-pane", mode: "idle_submit", receipt_id: row.receipt_id, verification_id: row.message_id,
      owner_key: "owner-A", wire_sha256: f.box.getHumanReceipt(row.receipt_id)!.wire_sha256 };
    expect(f.box.settleHumanReceipt(row.receipt_id, "worker", "owner-A", proof, "owner-A")).toBe(true);
    expect(() => f.box.rebindUnwrittenHumanReceipt(row.receipt_id, "worker", "owner-B", "wire B", "boot-1")).toThrow(/binding changed/);
    const other = f.receipt("another");
    expect(() => f.box.rebindUnwrittenHumanReceipt(other.receipt_id, "worker", "owner-B", "wire B", "boot-2")).toThrow(/owner is unavailable/);
    expect(() => f.box.rebindUnwrittenHumanReceipt(other.receipt_id, "reviewer", "owner-B", "wire B", "boot-1")).toThrow(/owner is unavailable/);
    const native = f.receipt("native");
    f.box.bindHumanReceipt(native.receipt_id, "worker", '["native-exec-v1","x"]', "wire N", "boot-1");
    expect(() => f.box.rebindUnwrittenHumanReceipt(native.receipt_id, "worker", "owner-B", "wire B", "boot-1")).toThrow(/binding changed/);
    for (const r of [other, native]) expect(f.box.getHumanReceipt(r.receipt_id)!.owner_key).not.toBe("owner-B");
  });
});

describe("the lifecycle's hook on each daemon", () => {
  it("asks the fleet for this instance, and a failure or no fleet method sends the message without a preparation", () => {
    const asked: unknown[][] = [], warned: unknown[] = [];
    const request = { receiptId: "r", content: "hi", meta: {} };
    const ctx = { logger: { info() {}, warn: (o: unknown) => { warned.push(o); }, error() {}, debug() {} },
      prepareHumanReceiptRedelivery: (...a: unknown[]) => { asked.push(a); return "token-1"; } } as unknown as LifecycleContext;
    const daemon: any = {};
    new InstanceLifecycle(ctx).attachHumanReceiptRedelivery("worker", daemon);
    expect(daemon.humanReceiptRedelivery(request)).toBe("token-1");
    expect(asked).toEqual([["worker", daemon, request]]);
    (ctx as any).prepareHumanReceiptRedelivery = () => { throw new Error("outbox closed"); };
    expect(daemon.humanReceiptRedelivery(request)).toBeNull();
    expect(warned).toHaveLength(1);
    delete (ctx as any).prepareHumanReceiptRedelivery;
    expect(daemon.humanReceiptRedelivery(request)).toBeNull();
  });
});
