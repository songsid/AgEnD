/**
 * M-5519: a message an update holds for a ClassicBot room's own agent. The hand-back only knew the agents in fleet.yaml, so it
 * dropped the message and marked it handled; a held schedule for a room was skipped the same way. Rooms count now, after a
 * finished update and an abandoned one. For an agent that is really gone, the sender is told (or General is).
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FleetManager } from "../src/fleet-manager.js";
import { DeliveryOutbox } from "../src/delivery-outbox.js";
import { t } from "../src/locale.js";
import { ackGeneration, advance, listHandback, newAttemptId, openAttempt, planGeneration, substep, writeDeferred, type AttemptRecord, type Stage } from "../src/update-journal.js";
import { QuiescenceBarrier, UPDATE_HANDBACK_COPY_KIND } from "../src/update-quiescence.js";

const cleanup: Array<() => void> = [];
afterEach(() => { for (const close of cleanup.splice(0)) close(); });
const version = (v: string) => ({ name: "@songsid/agend", version: v, integrity: null });

/** A message to `room` held by the real barrier in the real journal, then the fleet's restart. */
function held(platform: "telegram" | "web" = "telegram") {
  const dir = mkdtempSync(join(tmpdir(), "handback-rooms-"));
  const outbox = new DeliveryOutbox(join(dir, "outbox.db"), "boot-old");
  cleanup.push(() => { outbox.close(); rmSync(dir, { recursive: true, force: true }); });
  const rooms = [{ instanceName: "room", adapterId: "bot" }], sendText = vi.fn(async () => ({}));
  const fm: any = Object.assign(Object.create(FleetManager.prototype), {
    worlds: new Map(), dataDir: dir, deliveryOutbox: outbox, managerBootId: "boot-old", fleetConfig: { defaults: {}, instances: { general: { general_topic: true } } },
    classicChannels: { getAll: () => rooms }, adapters: new Map([["bot", { id: "bot", type: "telegram", sendText }]]),
    logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }, scheduleDeliveryOutboxPump: vi.fn(), notifyFleetError: vi.fn(() => true),
    scheduler: { runDeferredOccurrence: vi.fn(), recordInterruptedOccurrence: vi.fn() },
  });
  const id = newAttemptId(new Date(), "0badcafe");
  // A pid no process can have: never this one's, which takes over as the old fleet.
  const opened = openAttempt(dir, { id, kind: "update", updater: { pid: 4_200_021, start: { processStart: "x" } }, from: version("2.4.0"), to: version("2.4.1") });
  if (!opened.ok) throw new Error(opened.reason);
  const barrier = new QuiescenceBarrier(dir);
  barrier.bind(opened.attempt);
  expect(barrier.secondCheck({ pin: false, inPause: false, startupComplete: true, shuttingDown: false, reconcileInFlight: false, anotherClaim: false,
    scheduleInRun: false, outboxInFlight: false, agents: [], pending: [] }, true)).toBe("held");
  fm.quiescence = barrier;
  const payload = fm.humanReceiptPayload("room", { type: "fleet_inbound", targetSession: "room", content: "please look",
    meta: { chat_id: "chat-1", thread_id: "topic-2", message_id: "m-1", user: "Ada" } },
  platform === "web" ? { platform, adapter_id: null, user_id: null, username: null, platform_message_id: null, ingress: "web" }
    : { platform, adapter_id: "bot", user_id: "u-1", username: "Ada", platform_message_id: "m-1", ingress: "message" }, "please look");
  expect(fm.holdPaneSend("room", payload)).toBe(true);
  writeDeferred(dir, id, 2, { scheduleId: "s-1", runId: "r-1" });
  fm.quiescence = null; fm.managerBootId = "boot-new"; outbox.recoverForBoot("boot-new");
  const copies = () => outbox.listPending().filter(d => d.kind === UPDATE_HANDBACK_COPY_KIND);
  const acked = () => listHandback(dir, id).filter(e => e.kind === "inbox").map(e => e.acked);
  return { dir, outbox, fm, rooms, sendText, copies, acked, attempt: opened.attempt };
}
type Held = ReturnType<typeof held>;

const WAYS: Array<[string, (r: Held) => void]> = [
  ["a finished update", r => {
    let a: AttemptRecord = r.attempt;
    for (const stage of ["barrier", "stopping", "snapshotted", "installing", "trial", "proving", "committing"] as Stage[]) if (a.stage !== stage) a = advance(r.dir, a, stage);
    r.fm.deliverUpdateInbox(a); r.fm.runUpdateDeferred(a);
  }],
  ["an abandoned update", r => {
    const nonce = "d".repeat(32);
    let a = advance(r.dir, r.attempt, "abandoning", { note: "test" });
    a = planGeneration(r.dir, a, "old", nonce); a = ackGeneration(r.dir, a, nonce, process.pid); a = substep(r.dir, a, "restart-old");
    r.fm.walkUpdateHandback(a, { nonce, pid: process.pid });
  }],
];

describe.each(WAYS)("%s", (_name, finish) => {
  it("a room agent's held message is queued again and delivered to it, and its held schedule runs", async () => {
    const r = held();
    finish(r);
    expect(r.acked()).toEqual([true]);
    const [copy, ...more] = r.copies();
    expect(more).toEqual([]);
    expect(copy).toMatchObject({ targetInstance: "room", state: "queued", payload: { content: "please look", meta: { chat_id: "chat-1", message_id: "m-1" } } });
    const deliverToInstance = vi.fn(async (_target: string, _payload: Record<string, unknown>) => true);
    Object.assign(r.fm, { waitForDurableLaneRelease: () => Promise.resolve(), deliveryWorkerMode: () => "off", deliverToInstance });
    expect(r.outbox.claimExact(copy!.deliveryId, "boot-new", "daemon-1")).toBe("claimed");
    await r.fm.dispatchDurableDelivery({ ...r.outbox.get(copy!.deliveryId)!, targetDaemonBootId: "daemon-1" });
    expect(deliverToInstance).toHaveBeenCalledTimes(1);
    expect(deliverToInstance.mock.calls[0]![0]).toBe("room");
    expect(deliverToInstance.mock.calls[0]![1]).toMatchObject({ content: "please look", targetSession: "room" });
    const exists = r.fm.scheduler.runDeferredOccurrence.mock.calls[0]![2] as (name: string) => boolean;
    expect([exists("room"), exists("general"), exists("gone")]).toEqual([true, true, false]);
    expect(r.sendText).not.toHaveBeenCalled();
    expect(r.fm.notifyFleetError).not.toHaveBeenCalled();
  });

  it("a room that is gone: the message isn't queued, and its sender is told where they wrote it", async () => {
    const r = held();
    r.rooms.length = 0;
    finish(r);
    await Promise.resolve(); await Promise.resolve();
    expect(r.copies()).toEqual([]);
    expect(r.acked()).toEqual([true]);
    expect(r.sendText).toHaveBeenCalledExactlyOnceWith("chat-1", t("update.held_message_refused", "room"), expect.objectContaining({ threadId: "topic-2" }));
    expect(r.fm.notifyFleetError).not.toHaveBeenCalled();
  });
});

it("General is told when the sender can't be: the post fails, the bot is gone, or it was written in the web chat", async () => {
  const told = t("update.held_message_refused_from", "room", "Ada");
  const failed = held(); failed.rooms.length = 0; failed.sendText.mockRejectedValueOnce(new Error("chat not found"));
  const noBot = held(); noBot.rooms.length = 0; noBot.fm.adapters.clear();
  const web = held("web"); web.rooms.length = 0;
  for (const r of [failed, noBot, web]) {
    WAYS[1]![1](r);
    await vi.waitFor(() => expect(r.fm.notifyFleetError).toHaveBeenCalledExactlyOnceWith(told, expect.objectContaining({ throttle: false })));
    expect(r.acked()).toEqual([true]);
  }
  expect(web.sendText).not.toHaveBeenCalled();
});
