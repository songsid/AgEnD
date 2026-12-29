/**
 * M-5515 (Fable's probe on M-5513): an administrator's Clear accepts the agent's current conversation as their own work.
 * A message taken in but still waiting isn't in that conversation, and nothing counts its sender again when it arrives,
 * so after a Clear it acted without contact approval. While such a message waits, the Clear is refused and says why.
 */
import { afterEach, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { ServerResponse, type IncomingMessage } from "node:http";
import { FleetManager } from "../src/fleet-manager.js";
import { DeliveryOutbox } from "../src/delivery-outbox.js";
import { ORIGIN_WAITING } from "../src/contact-auth-store.js";
import { handleContactAuthorizationApi } from "../src/contact-auth-api.js";
import { ackGeneration, advance, newAttemptId, openAttempt, planGeneration, substep } from "../src/update-journal.js";
import { QuiescenceBarrier } from "../src/update-quiescence.js";
import type { ContactOrigin, ContactPerson } from "../src/contact-auth-types.js";

const admin: ContactPerson = { platform: "discord", adapterId: "fake-bot", userId: "fake-admin", label: "Fleet admin" };
const member: ContactPerson = { ...admin, userId: "fake-member", label: "Room member" };
const cleanup: Array<() => void> = [];
afterEach(() => { for (const close of cleanup.splice(0)) close(); });

function rig(registered = false) {
  const dir = mkdtempSync(join(tmpdir(), "origin-waiting-"));
  const outbox = new DeliveryOutbox(join(dir, "outbox.db"));
  cleanup.push(() => { outbox.close(); rmSync(dir, { recursive: true, force: true }); });
  const room = { instanceName: "worker", adapterId: "fake-bot", restrictedMode: true };
  const fm: any = Object.assign(Object.create(FleetManager.prototype), {
    deliveryOutbox: outbox, managerBootId: "fake-boot", dataDir: dir, fleetConfig: { defaults: {}, instances: { worker: { backend: "codex" }, peer: { backend: "codex" } } },
    adapters: new Map([["fake-bot", { id: "fake-bot", type: "discord" }]]), worlds: new Map(), lifecycle: { daemons: new Map() },
    getInstanceAdapterId: () => "fake-bot", adminListOf: () => [admin.userId], isFleetAdmin: (id: string) => id === admin.userId,
    webChatOwner: () => ({ kind: "fleet" }), hubAgentToken: () => "fake-generation", hubContactRestricted: () => false, emitSseEvent: vi.fn(),
    contactActor: () => admin, logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() }, scheduleDeliveryOutboxPump: vi.fn(), ensureDeliveryOutbox: vi.fn(),
    // Recreate pending human rows for a retained-origin worker from before migration.
    // Registered rooms and their children instead use the live turn and reject Clear outright.
    ...(!registered && { takesPersonOrigin: () => true }),
    classicChannels: { getAll: () => registered ? [room] : [], getBackendByInstance: () => "claude-code", isAdmin: (id: string) => id === admin.userId },
  });
  const store = outbox.contactAuthorizations;
  /** Taken in as the room's message is: the receipt is written and the sender counted, before the agent has it. */
  const takeIn = (who: ContactPerson, target = "worker"): string => fm.humanReceiptPayload(target, { type: "fleet_inbound", content: `${who.label} asks`, meta: {} },
    { platform: "discord", adapter_id: "fake-bot", user_id: who.userId, username: who.label, platform_message_id: `m-${who.userId}`, ingress: "message" },
    `${who.label} asks`).meta.human_receipt_id;
  /** Delivered for real: bound to its pane and settled on a positive proof. */
  const deliver = (id: string, boot = "fake-boot", target = "worker"): void => {
    const row = outbox.bindHumanReceipt(id, target, "owned-pane", "the text as written", boot);
    expect(outbox.settleHumanReceipt(id, target, "owned-pane", { receipt_id: id, verification_id: row.message_id, owner_key: "owned-pane",
      wire_sha256: row.wire_sha256, mode: "idle_submit", tag: "unique-id-pane" }, "owned-pane")).toBe(true);
  };
  const page = (target = "worker") => { const p = fm.contactPermissions(target, admin); return { revision: p.revision, originRevision: p.originState.revision, generation: p.originState.generation }; };
  const clear = (target = "worker") => fm.clearContactOrigin(target, page(target), admin);
  const needsApproval = (target = "worker"): boolean => fm.contactService().needsApplication(target);
  return { dir, fm, outbox, store, room, takeIn, deliver, page, clear, needsApproval };
}

it("a member's message still waiting: the Clear is refused, nothing changes, and the message arrives under approval", () => {
  const r = rig();
  r.deliver(r.takeIn(admin));
  const waiting = r.takeIn(member);
  expect(r.outbox.getHumanReceipt(waiting)?.state).toBe("queued");
  const before = r.store.origin("worker"), revision = r.store.originRevision("worker");
  expect(() => r.clear()).toThrow(ORIGIN_WAITING);
  expect(r.store.origin("worker")).toEqual(before);
  expect(r.store.originRevision("worker")).toBe(revision);
  expect(r.store.histories("worker")).toEqual([]);
  r.deliver(waiting);
  expect(r.needsApproval()).toBe(true);
});

it("once the agent has the message it is part of the conversation the administrator accepts: the Clear works", () => {
  const r = rig();
  r.deliver(r.takeIn(member));
  expect(r.clear().originState).toMatchObject({ kind: "human", people: [admin] });
  expect(r.needsApproval()).toBe(false);
});

it("only a message that needs approval holds the Clear: an administrator's own doesn't", () => {
  const r = rig();
  r.deliver(r.takeIn(member));
  r.takeIn(admin);
  expect(r.clear().originState).toMatchObject({ kind: "human", people: [admin] });
});

it("one of several still waiting is enough, whatever was delivered after it", () => {
  const r = rig();
  const first = r.takeIn(member), second = r.takeIn({ ...member, userId: "fake-second" });
  r.deliver(second);
  expect(() => r.clear()).toThrow(ORIGIN_WAITING);
  r.deliver(first);
  expect(r.clear().originState.kind).toBe("human");
});

it("a message that was given up on (its receipt uncertain) doesn't hold the Clear for ever", () => {
  const r = rig();
  const lost = r.takeIn(member);
  r.outbox.markHumanReceiptUncertain(lost, "worker");
  expect(r.clear().originState.kind).toBe("human");
});

it("a legacy room asks for no approval, so nothing is held there", () => {
  const r = rig(true);
  r.takeIn(member);
  r.room.restrictedMode = false;
  expect(r.clear().originState.kind).toBe("human");
});

const memberOrigin: ContactOrigin = { kind: "human", people: [member], receiptIds: [], chain: ["peer"] };
const row = (outbox: DeliveryOutbox, target = "worker") => (outbox as any).db.prepare("SELECT delivery_id,state FROM deliveries WHERE target_instance=?").get(target) as { delivery_id: string; state: string };
const arrived = (outbox: DeliveryOutbox, target = "worker") => (outbox as any).db.prepare("UPDATE deliveries SET state='delivered' WHERE target_instance=?").run(target);

it("a task board notice carrying a member's words waits the same way, until it is delivered", () => {
  const r = rig();
  r.fm.admitTaskBoardNotice("worker", "A comment on your card", "fake-notice", { peer: [memberOrigin, { ...memberOrigin, people: [admin] }] });
  expect(row(r.outbox).state).toBe("queued");
  expect(() => r.clear()).toThrow(ORIGIN_WAITING);
  arrived(r.outbox);
  expect(r.clear().originState.kind).toBe("human");
});

it("another agent's message that brings a member's origin waits the same way, until it is delivered", () => {
  const r = rig();
  // This person manages the sending agent, so its send needs no approval there; on "worker" they aren't an administrator.
  r.fm.contactAdminOf = (name: string, person: ContactPerson) => person.userId === admin.userId || (name === "peer" && person.userId === member.userId);
  r.store.inheritOrigin("peer", memberOrigin);
  r.fm.getDaemonBootId = () => "fake-peer-boot"; r.fm.publishTraffic = vi.fn();
  r.fm.admitDurableDelivery({ operationId: "fake-op", sourceInstance: "peer", sourceDaemonBootId: "fake-peer-boot", targetInstance: "worker", kind: "fleet_inbound",
    correlationId: "fake-correlation", payload: { type: "fleet_inbound", content: "A peer's request", meta: {} } });
  expect(row(r.outbox).state).toBe("queued");
  expect(() => r.clear()).toThrow(ORIGIN_WAITING);
  arrived(r.outbox);
  expect(r.clear().originState.kind).toBe("human");
});

it("a member's message to a restricted room's sub-topic, held by an update, keeps holding the Clear: after the restart, and as the copy handed back, even after delivery", () => {
  const r = rig(true);
  const clearChild = () => r.fm.clearContactOrigin("child", { revision: 0, originRevision: 0, generation: "fake-generation" }, admin);
  // As in a real fleet: the room's own agent isn't in fleet.yaml, its sub-topic is, and it follows the room's restricted mode.
  Object.assign(r.room, { channelId: "2", createdAt: "2026-12-24T00:00:00.000Z" });
  Object.assign(r.fm.classicChannels, { getInstanceByChannel: () => "worker", getModel: () => undefined });
  r.fm.fleetConfig = { defaults: {}, channels: [{ id: "fake-bot", type: "discord", group_id: "1" }], instances: {} };
  const parent = r.fm.classicSubTopicParent("worker");
  r.fm.fleetConfig.instances.child = { backend: "claude-code", working_directory: r.dir, parent: "worker", agent_nonce: "b".repeat(32),
    sub_topic: { title: "Side question", started_by: "Ann", started_at: new Date().toISOString(), state: "open", folder: "folder", room: parent.agent_nonce } };
  expect(r.fm.policyRoom("child")).toBe(r.room);
  expect(r.fm.classicContactRestricted("child")).toBe(true);
  const id = newAttemptId(new Date(), "0badcafe"), version = (v: string) => ({ name: "@songsid/agend", version: v, integrity: null });
  // A pid no process can have: never this one's, which takes over as the old fleet.
  const opened = openAttempt(r.dir, { id, kind: "update", updater: { pid: 4_200_021, start: { processStart: "x" } }, from: version("2.4.0"), to: version("2.4.1") });
  if (!opened.ok) throw new Error(opened.reason);
  const barrier = new QuiescenceBarrier(r.dir);
  barrier.bind(opened.attempt);
  expect(barrier.secondCheck({ pin: false, inPause: false, startupComplete: true, shuttingDown: false, reconcileInFlight: false, anotherClaim: false,
    scheduleInRun: false, outboxInFlight: false, agents: [], pending: [] }, true)).toBe("held");
  r.fm.quiescence = barrier;
  const taken = r.fm.humanReceiptPayload("child", { type: "fleet_inbound", content: "tell the other agent", meta: {} },
    { platform: "discord", adapter_id: "fake-bot", user_id: member.userId, username: member.label, platform_message_id: "m-held", ingress: "message" }, "tell the other agent");
  expect(r.fm.holdPaneSend("child", taken)).toBe(true);
  expect(clearChild).toThrow("forbidden");
  // The old version is started again, and takes back what the update held.
  r.fm.quiescence = null; r.fm.managerBootId = "fake-boot-2";
  r.outbox.recoverForBoot("fake-boot-2");
  expect(r.outbox.getHumanReceipt(taken.meta.human_receipt_id)?.state).toBe("uncertain");
  expect(clearChild, "only in the update's journal").toThrow("forbidden");
  r.deliver(r.takeIn(admin, "child"), "fake-boot-2", "child");   // a newer message drops the notes of receipts that no longer wait
  expect(clearChild).toThrow("forbidden");
  const nonce = "d".repeat(32);
  let attempt = advance(r.dir, opened.attempt, "abandoning", { note: "test" });
  attempt = planGeneration(r.dir, attempt, "old", nonce);
  attempt = ackGeneration(r.dir, attempt, nonce, process.pid);
  attempt = substep(r.dir, attempt, "restart-old");
  r.fm.walkUpdateHandback(attempt, { nonce, pid: process.pid });
  expect(row(r.outbox, "child").state).toBe("queued");
  expect(clearChild).toThrow("forbidden");
  expect(r.needsApproval("child")).toBe(true);
  arrived(r.outbox, "child");
  expect(clearChild).toThrow("forbidden");
  expect(r.needsApproval("child")).toBe(true);
});

it("a held copy whose receipt is gone counts as unknown, and an administrator's own holds nothing", () => {
  const r = rig();
  const copy = (key: string, id: string) => r.fm.updateHandbackPorts().admitCopy(key, { type: "fleet_inbound", content: "held", meta: { human_receipt_id: id } }, "worker", false);
  const own = r.takeIn(admin);
  copy("update-handback:x:000000000001", own);
  expect(r.clear().originState.kind).toBe("human");
  // From the web chat, with the sender verified: the same person, stored next to the message's origin.
  const fromWeb = (who: ContactPerson): string => r.fm.humanReceiptPayload("worker", { type: "fleet_inbound", content: "from the web", meta: {} },
    { platform: "web", adapter_id: null, user_id: null, username: null, platform_message_id: null, ingress: "web",
      authority: { kind: "web-verified", actor: { adapter_id: "fake-bot", user_id: who.userId }, authority_epoch: 0,
        session: { handle: "fake-session", peer: "loopback", signed_in_at: "2026-12-24T00:00:00.000Z", authorized_at: "2026-12-24T00:00:00.000Z" } } }, "from the web").meta.human_receipt_id;
  copy("update-handback:x:000000000003", fromWeb(admin));
  expect(r.clear().originState.people).toEqual([admin]);
  copy("update-handback:x:000000000002", "no-such-receipt");
  expect(() => r.clear()).toThrow(ORIGIN_WAITING);
});

it("the notes about waiting messages don't pile up: delivered ones go when the next message comes, all go with a Clear", () => {
  const r = rig();
  const count = () => ((r.outbox as any).db.prepare("SELECT COUNT(*) n FROM contact_auth_origin_waiting").get() as { n: number }).n;
  for (let i = 0; i < 5; i++) r.deliver(r.takeIn(member));
  expect(count()).toBe(1);
  r.clear();
  expect(count()).toBe(0);
});

it("the page's request answers 409 with its own reason", async () => {
  const r = rig();
  r.takeIn(member);
  const req = Readable.from([JSON.stringify(r.page())]) as unknown as IncomingMessage;
  req.method = "POST";
  const answered = new Promise<{ status: number; body: unknown }>(resolve => {
    const res = new ServerResponse(req); let status = 0;
    res.writeHead = ((code: number) => { status = code; return res; }) as typeof res.writeHead;
    res.end = ((value?: unknown) => { resolve({ status, body: JSON.parse(String(value)) }); return res; }) as typeof res.end;
    handleContactAuthorizationApi(req, res, new URL("http://localhost/ui/api/instances/worker/contact-permissions/origin-clear"), r.fm);
  });
  expect(await answered).toEqual({ status: 409, body: { error: "origin-waiting" } });
});
