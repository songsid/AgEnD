/**
 * S-406 (Fable's verification of M-4547 on M-4549), behaviour-neutral backlog:
 * 1. P1-3: a cancel (epoch change) during the opt-in pre_task_command defers the durable delivery as one while queued does,
 *    so its lane is released — a bare return left the row delivering until a restart.
 * 2. P2-1: one operation is one delivery whatever kind a retry names: the source key drops the kind; a reused operationId
 *    returns the stored row.
 * 3. P2-1: the target inherits the sender's origin only for a delivery admitted now — a refused admission or a duplicate
 *    leaves origins unchanged.
 * 4. P2-2: markNotDelivered for age / limit ends the ask's open reply obligation in the same transaction; unverifiable
 *    keeps it.
 */
import { afterEach, expect, it, vi } from "vitest";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { FleetManager } from "../src/fleet-manager.js";
import { DeliveryOutbox } from "../src/delivery-outbox.js";
import { Daemon } from "../src/daemon.js";
import type { ContactOrigin, ContactPerson } from "../src/contact-auth-types.js";

const cleanups: (() => void)[] = [];
afterEach(() => { for (const close of cleanups.splice(0)) close(); vi.restoreAllMocks(); });
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "s406-")); cleanups.push(() => rmSync(d, { recursive: true, force: true })); return d; };
const admin: ContactPerson = { platform: "discord", adapterId: "fake-dc", userId: "fake-admin", label: "Admin" };
const origin = (person: ContactPerson): ContactOrigin => ({ kind: "human", people: [person], receiptIds: [`r-${person.userId}`], chain: ["room"] });

function fleet() {
  const directory = tmp(), outbox = new DeliveryOutbox(join(directory, "outbox.db"));
  cleanups.push(() => outbox.close());
  // Exercise inherited origin on an ordinary fleet sender. Restricted rooms need a live turn.
  const fm: any = Object.assign(Object.create(FleetManager.prototype), {
    dataDir: directory, deliveryOutbox: outbox, managerBootId: "fake-manager",
    fleetConfig: { defaults: {}, instances: { room: { working_directory: directory }, worker: { working_directory: directory }, peer: { working_directory: directory } } },
    classicChannels: { getAll: () => [], isAdmin: (id: string) => id === admin.userId, setRestrictedMode: () => {} },
    adapters: new Map([["fake-dc", { id: "fake-dc", type: "discord" }]]), worlds: new Map(), getPrimaryAdapterId: () => "fake-dc",
    adminListOf: () => [admin.userId], getDaemonBootId: (name: string) => `${name}-boot`, hubAgentToken: (name: string) => `${name}-gen`,
    hubContactRestricted: () => false, generalLocationDeliveryHold: () => null,
    scheduleDeliveryOutboxPump: vi.fn(), publishTraffic: vi.fn(), emitSseEvent: vi.fn(), needsYouItems: () => [],
    lifecycle: { daemons: new Map() }, logger: { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() },
    contactPermissions: () => ({ revision: outbox.contactAuthorizations.policy("room", "room-gen").revision, mode: "legacy", canManage: true, canSetMode: true, eligibleApprovers: [admin] }),
  });
  const admit = (op: string, kind = "fleet_inbound", target = "peer") => fm.admitDurableDelivery({ operationId: op, sourceInstance: "room", sourceDaemonBootId: "room-boot",
    targetInstance: target, kind, correlationId: "fake-correlation", payload: { type: "fleet_inbound", content: "Synthetic question" } });
  return { fm, outbox, store: outbox.contactAuthorizations, admit };
}

it("2: a reused operationId returns the stored row, whatever kind the retry names", () => {
  const f = fleet();
  f.store.inheritOrigin("room", origin(admin));
  const first = f.admit("op-1", "fleet_inbound");
  const again = f.admit("op-1", "report");
  expect(again).toMatchObject({ deliveryId: first.deliveryId, duplicate: true, kind: "fleet_inbound" });
  expect(f.outbox.get(first.deliveryId)?.kind).toBe("fleet_inbound");
});

it("3: the origin is inherited only by a delivery admitted now — not by a refused admission, not by a duplicate", () => {
  const f = fleet();
  f.store.inheritOrigin("room", origin(admin));
  const refused = vi.spyOn(f.outbox as any, "admitInternal").mockImplementationOnce(() => { throw Error("Durable delivery store is full"); });
  expect(() => f.admit("op-refused")).toThrow("full");
  expect(f.store.origin("peer") ?? null).toBeNull();
  refused.mockRestore();
  f.admit("op-2");
  expect(f.store.origin("peer")?.people).toEqual([admin]);
  const before = f.store.origin("peer");
  // The sender's origin grows (another receipt of the admin's); the same operation again is a duplicate: nothing more is inherited.
  f.store.inheritOrigin("room", { ...origin(admin), receiptIds: ["r-second"] });
  expect(f.store.origin("room")?.receiptIds).toContain("r-second");
  expect(f.admit("op-2").duplicate).toBe(true);
  expect(f.store.origin("peer")).toEqual(before);
  expect(f.store.origin("peer")?.receiptIds).not.toContain("r-second");
});

function delivered(outbox: DeliveryOutbox, op: string, requiresReply = true) {
  const d = outbox.admit({ operationId: op, sourceKey: `mcp:leader:${op}:general`, sourceInstance: "leader", sourceDaemonBootId: "sb", targetInstance: "general",
    kind: "fleet_inbound", correlationId: `cid-${op}`, payload: { type: "fleet_inbound", content: "please answer", meta: { requires_reply: requiresReply ? "true" : "false", correlation_id: `cid-${op}` } } }).delivery;
  const c = outbox.claimNext("manager-1", () => "boot", new Set())!;
  outbox.begin(d.deliveryId, "boot", c.attemptNo, { backend: "claude-code", backendVersion: null, windowId: "@w", transcriptPath: "/t", transcriptOffset: 0, transcriptSessionId: "/t", submissionMode: "idle_submit" });
  outbox.complete(d.deliveryId, "boot", c.attemptNo, "delivered", "proof");
  return d;
}
const obligation = (outbox: DeliveryOutbox, deliveryId: string) =>
  (outbox as any).db.prepare("SELECT state, expired_at FROM reply_obligations WHERE request_delivery_id=?").get(deliveryId) as { state: string; expired_at: string | null } | undefined;

it("3 (Fable #5307): if inheriting the origin fails, nothing is admitted — no delivery goes out without its origin", () => {
  const f = fleet();
  f.store.inheritOrigin("room", origin(admin));
  vi.spyOn(f.store, "inheritOrigin").mockImplementationOnce(() => { throw Error("origin write failed"); });
  expect(() => f.admit("op-fail")).toThrow("origin write failed");
  expect((f.outbox as any).db.prepare("SELECT COUNT(*) n FROM deliveries WHERE operation_id='op-fail'").get()).toEqual({ n: 0 });
  expect(f.store.origin("peer") ?? null).toBeNull();
  // The same operation once the origin can be written: admitted, and the origin with it.
  const ok = f.admit("op-fail");
  expect(ok.duplicate).toBe(false);
  expect(f.store.origin("peer")?.people).toEqual([admin]);
});

it("4: not delivered for age / limit ends the ask's open reply obligation; unverifiable keeps it; nothing else moves", () => {
  const root = tmp(), outbox = new DeliveryOutbox(join(root, "delivery-outbox.db"), "manager-1");
  cleanups.push(() => outbox.close());
  // All delivered first: a not-delivered move queues the sender's notice, which the next claim would take.
  const closed = delivered(outbox, "op-a"), kept = delivered(outbox, "op-b"), other = delivered(outbox, "op-c"), third = delivered(outbox, "op-d");
  expect(obligation(outbox, closed.deliveryId)?.state).toBe("open");
  expect(outbox.markNotDelivered(closed.deliveryId, "general", "not delivered: age", { closeObligation: true })).toBe(true);
  expect(obligation(outbox, closed.deliveryId)).toMatchObject({ state: "expired", expired_at: expect.any(String) });
  expect(outbox.get(closed.deliveryId)?.state).toBe("failed");
  expect(outbox.markNotDelivered(kept.deliveryId, "general", "not delivered: unverifiable")).toBe(true);
  expect(obligation(outbox, kept.deliveryId)?.state).toBe("open");
  expect(obligation(outbox, other.deliveryId)?.state).toBe("open");
  // A refused move (another target) closes nothing either.
  expect(outbox.markNotDelivered(third.deliveryId, "someone-else", "x", { closeObligation: true })).toBe(false);
  expect(obligation(outbox, third.deliveryId)?.state).toBe("open");
});

it("4: the daemon asks to close the obligation for age and limit, never for unverifiable", () => {
  const root = tmp(), dir = join(root, "instances", "general"); mkdirSync(dir, { recursive: true });
  const daemon: any = new Daemon("general", { backend: "claude-code", working_directory: root, log_level: "silent",
    restart_policy: { max_retries: 0, backoff: "linear", reset_after: 0 }, context_guardian: { max_age_hours: 0, grace_period_ms: 600000 } } as any,
    dir, false, undefined as any, undefined, { info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn(), child() { return this; } } as any);
  const calls: unknown[][] = [];
  daemon.deliveryOutbox = { markNotDelivered: (...a: unknown[]) => { calls.push(a); return true; } };
  vi.spyOn(daemon, "settleQueuedHandoff").mockImplementation(() => {});
  for (const why of ["age", "limit", "unverifiable"]) daemon.expireSignInHeld({ meta: { delivery_id: `d-${why}` } }, why);
  expect(calls.map((c) => [c[0], c[3]])).toEqual([["d-age", { closeObligation: true }], ["d-limit", { closeObligation: true }], ["d-unverifiable", { closeObligation: false }]]);
});

it("1: a cancel during the pre-task command defers the durable delivery (its lane is released), as a cancel while queued does", async () => {
  const root = tmp(), dir = join(root, "instances", "general"); mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "window-id"), "@private");
  const daemon: any = new Daemon("general", { backend: "claude-code", working_directory: root, log_level: "silent", pre_task_command: "/clear",
    restart_policy: { max_retries: 0, backoff: "linear", reset_after: 0 }, context_guardian: { max_age_hours: 0, grace_period_ms: 600000 } } as any,
    dir, false, undefined as any, undefined, { info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn(), child() { return this; } } as any);
  daemon.tmux = { getWindowId: () => "@private" };                  // an owned pane (nothing is pasted in this test)
  let current = true;
  vi.spyOn(daemon, "isDeliveryEpochCurrent").mockImplementation(() => current);
  const pre = vi.spyOn(daemon, "deliverMessage").mockImplementation(async () => { current = false; });   // the person cancels meanwhile
  const defer = vi.spyOn(daemon, "deferDurableDelivery").mockImplementation(() => {});
  daemon.pushChannelMessage("Synthetic task", { delivery_id: "d-1", delivery_attempt: "1" }, undefined, 1);
  await daemon.pasteLock;
  expect(pre.mock.calls[0]?.[0]).toBe("/clear");
  expect(defer).toHaveBeenCalledTimes(1);
  expect(defer).toHaveBeenCalledWith(expect.objectContaining({ delivery_id: "d-1" }), "delivery epoch changed during the pre-task command");
});
