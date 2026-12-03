/**
 * M-4119 (a project agent, 12/3): a person's Discord message after a mid-turn stop and a start was accepted, then never written.
 * The fleet's delivery epoch for the instance had moved to 1 with the stop; the new daemon began at 0 and took the 1 only
 * when the message reached it. Its human-receipt owner includes that epoch, so the owner bound at admission no longer
 * matched at the write: "Human delivery ownership changed", logged as "pasteLock delivery error — chain continues", and
 * nothing else. The first person's message after each start was lost (06:37:06 and 06:41:57).
 *   1. The daemon now takes the fleet's epoch before the owner is captured, so that message is delivered.
 *   2. A person's message that still throws before its write is reported failed (❌), not dropped silently.
 * Real FM binder + Daemon write path + private SQLite outbox, as in human-receipts-1756; no runtime or adapters.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Daemon } from "../src/daemon.js";
import { CodexBackend } from "../src/backend/codex.js";
import { FleetManager } from "../src/fleet-manager.js";
import { DeliveryOutbox } from "../src/delivery-outbox.js";
import { nativeHumanOrigin } from "../src/human-delivery-receipts.js";

const log: any = { info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn(), child() { return this; } };
const codexIdle = "› Ask Codex to do anything\n  Context 100% left";
const codexBusy = "• Working (1s • esc to interrupt)\n" + codexIdle;
const person = nativeHumanOrigin("discord", "bot-one", "42", "person", false, "900")!;
let savedEnv: Record<string, string | undefined>;
const roots: Array<{ root: string; outbox: DeliveryOutbox; daemon: any }> = [];
beforeEach(() => { savedEnv = Object.fromEntries(["HOME", "AGEND_HOME", "CODEX_HOME"].map(k => [k, process.env[k]])); });
afterEach(() => {
  for (const h of roots.splice(0)) { h.daemon.fenceDeliveryWritesForStop(); h.outbox.close(); rmSync(h.root, { recursive: true, force: true }); }
  for (const [k, v] of Object.entries(savedEnv)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  vi.useRealTimers(); vi.restoreAllMocks();
});

/** A freshly started daemon (its own epoch 0) behind a fleet whose epoch for it is `fleetEpoch`. */
function harness(fleetEpoch: number) {
  vi.useFakeTimers();
  const root = mkdtempSync(join(tmpdir(), "agend-m4119-"));
  process.env.HOME = root; process.env.AGEND_HOME = root; process.env.CODEX_HOME = join(root, "codex");
  const outbox = new DeliveryOutbox(join(root, "outbox.db"), "manager", {});
  const dir = join(root, "instances/site"); mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, "window-id"), "@private");
  const daemon: any = new Daemon("site", { backend: "codex", working_directory: root, log_level: "silent",
    restart_policy: { max_retries: 0, backoff: "linear", reset_after: 0 },
    context_guardian: { max_age_hours: 0, grace_period_ms: 600000 } } as any, dir, false, new CodexBackend(dir) as any, undefined, log);
  const state = { pane: codexIdle, wire: "" };
  const tmux = {
    getWindowId: () => "@private", capturePane: vi.fn(async () => state.pane), getPaneInputMode: async () => "raw",
    isWindowAlive: async () => true,
    pasteBuffer: vi.fn(async (wire: string) => { state.wire = wire; state.pane = "› " + wire.replaceAll("\n", "\n  ") + "\n  Context 100% left"; return true; }),
    sendSpecialKey: vi.fn(async () => { state.pane = "› " + state.wire.split("\n")[0] + "\n" + codexBusy; return true; }),
    getLastPasteError: () => null, isLastPasteFailureRecoverable: () => false, getLastSendSpecialKeyError: () => null,
  };
  daemon.controlClient = { isIdle: () => true, waitUntilIdle: async () => true, hasOutputSince: () => false,
    getLastOutputAt: () => 0, getObservationResetAt: () => 0 };
  vi.spyOn(daemon, "wake").mockResolvedValue(undefined);
  vi.spyOn(daemon, "probeBlockingDialog").mockResolvedValue({ state: "clear" });
  vi.spyOn(daemon, "waitForInputTransientToClear").mockResolvedValue(true);
  vi.spyOn(daemon, "paneReadinessForDelivery").mockResolvedValue("ready");
  vi.spyOn(daemon, "waitForPaneReadyForDelivery").mockResolvedValue(true);
  vi.spyOn(daemon, "hasPositiveDeliveryInput").mockResolvedValue(true);
  vi.spyOn(daemon, "markTurnStarted").mockImplementation(() => {});
  daemon.tmux = tmux;
  const fm: any = Object.assign(Object.create(FleetManager.prototype), {
    managerBootId: "manager", deliveryOutbox: outbox, logger: log, shuttingDown: false,
    deliveryEpochs: new Map([["site", fleetEpoch]]), lastDeliveryAt: new Map(), ipcWaitTails: new Map(),
    lifecycle: { daemons: new Map([["site", daemon]]), epochOf: () => 6, isPaused: () => false },
    instanceIpcClients: new Map([["site", { connected: true, send: vi.fn((p: any) => {
      daemon.pushChannelMessage(p.content, p.meta, undefined, p.delivery_epoch);
      return true;
    }) }]]),
  });
  const failed: unknown[] = [];
  daemon.on("message_failed", (s: unknown) => failed.push(s));
  roots.push({ root, outbox, daemon });
  return { outbox, fm, daemon, tmux, failed };
}

async function deliver(h: ReturnType<typeof harness>) {
  const payload = { type: "fleet_inbound", content: "我回來了，繼續剛才的", meta: { message_id: "900", chat_id: "room", user: "person",
    user_id: "42", source: "discord", adapter_id: "bot-one" } };
  await h.fm.deliverHumanToInstance("site", payload, person, payload.content);
  await vi.advanceTimersByTimeAsync(60_000);
  const sent = h.fm.instanceIpcClients.get("site").send.mock.calls.at(-1)[0];
  return h.outbox.getHumanReceipt(sent.meta.human_receipt_id)!;
}

describe("M-4119: a person's message after a stop and a start", () => {
  it("is delivered to a fresh daemon when the fleet's delivery epoch has moved (the 06:37 and 06:41 losses)", async () => {
    const h = harness(1);
    expect(h.daemon.deliveryEpoch).toBe(0);
    const row = await deliver(h);
    expect(row.state).toBe("delivered");
    expect(row.proof_tag).toBe("unique-id-pane");
    expect(h.tmux.pasteBuffer).toHaveBeenCalledOnce();
    expect(h.tmux.pasteBuffer.mock.calls[0][0]).toContain("我回來了，繼續剛才的");
    expect(h.daemon.deliveryEpoch).toBe(1);
    expect(log.warn).not.toHaveBeenCalledWith(expect.anything(), "pasteLock delivery error — chain continues");
    expect(h.failed).toEqual([]);
  });

  it("the epoch a daemon takes from the fleet only ever rises", () => {
    const h = harness(0);
    h.daemon.adoptFleetDeliveryEpoch(3);
    h.daemon.adoptFleetDeliveryEpoch(1);
    h.daemon.adoptFleetDeliveryEpoch(Number.NaN);
    expect(h.daemon.deliveryEpoch).toBe(3);
  });

  it("one that still throws before its write is reported failed (❌), not dropped silently", async () => {
    const h = harness(0);
    vi.spyOn(h.daemon, "prepareHumanReceiptWrite").mockImplementation(() => { throw new Error("Human delivery ownership changed"); });
    const row = await deliver(h);
    expect(h.tmux.pasteBuffer).not.toHaveBeenCalled();
    expect(row.state).not.toBe("delivered");
    expect(h.failed).toEqual([{ chatId: "room", messageId: "900", phase: "exception", proof: "threw" }]);
  });

  it("one that throws after its paste started gets no ❌: the CLI may already have it (#826 class, Fable #4768 D5)", async () => {
    const h = harness(0);
    h.tmux.sendSpecialKey.mockImplementation(async () => { throw new Error("tmux went away during Enter"); });
    await deliver(h);
    expect(h.tmux.pasteBuffer).toHaveBeenCalledOnce();
    expect(h.tmux.sendSpecialKey).toHaveBeenCalled();
    expect(h.failed).toEqual([]);
  });

  it("a cancel's own drop stays the cancel's notice, with no ❌ added", async () => {
    const h = harness(0);
    vi.spyOn(h.daemon, "prepareHumanReceiptWrite").mockImplementation(() => {
      h.daemon.deliveryEpoch++;                       // the person cancelled while this message was being written
      throw new Error("Human delivery context changed");
    });
    await deliver(h);
    expect(h.tmux.pasteBuffer).not.toHaveBeenCalled();
    expect(h.failed).toEqual([]);
  });
});
