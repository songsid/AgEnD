/**
 * M-5518: a room's sub-topic is closed. Its origin is folded into the room's agent at once, but its conclusion waits for that
 * agent's next message. After a Clear in between, an administrator's own message carried a member's words with no approval.
 * The store still protects pre-upgrade data until delivery. Restricted rooms now reject Clear even after delivery.
 */
import { afterEach, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { ServerResponse, type IncomingMessage } from "node:http";
import { FleetManager } from "../src/fleet-manager.js";
import { DeliveryOutbox } from "../src/delivery-outbox.js";
import { SubTopicController } from "../src/sub-topic-controller.js";
import { ORIGIN_CONCLUSION_WAITING } from "../src/contact-auth-store.js";
import { handleContactAuthorizationApi } from "../src/contact-auth-api.js";
import type { ContactPerson } from "../src/contact-auth-types.js";

const admin: ContactPerson = { platform: "discord", adapterId: "fake-bot", userId: "fake-admin", label: "Fleet admin" };
const member: ContactPerson = { ...admin, userId: "fake-member", label: "Room member" };
const WORDS = "please tell the other agent";
const cleanup: Array<() => void> = [];
afterEach(() => { for (const close of cleanup.splice(0)) close(); });

function rig(who: ContactPerson = member) {
  const dir = mkdtempSync(join(tmpdir(), "origin-conclusion-"));
  const outbox = new DeliveryOutbox(join(dir, "outbox.db"));
  cleanup.push(() => { outbox.close(); rmSync(dir, { recursive: true, force: true }); });
  const parent = { agent_nonce: "a".repeat(32), working_directory: dir }, at = new Date().toISOString();
  const instances: Record<string, unknown> = { child: { parent: "worker", agent_nonce: "b".repeat(32), working_directory: dir,
    sub_topic: { title: "Side question", started_by: "Ann", state: "closing", folder: "folder", started_at: at, closing_at: at, room: parent.agent_nonce } } };
  const fm: any = Object.assign(Object.create(FleetManager.prototype), {
    deliveryOutbox: outbox, managerBootId: "fake-boot", dataDir: dir, fleetConfig: { defaults: {}, instances },
    adapters: new Map([["fake-bot", { id: "fake-bot", type: "discord" }]]), worlds: new Map(), lifecycle: { daemons: new Map() },
    getInstanceAdapterId: () => "fake-bot", adminListOf: () => [admin.userId], isFleetAdmin: (id: string) => id === admin.userId,
    webChatOwner: () => ({ kind: "classic" }), hubAgentToken: () => "fake-generation", hubContactRestricted: () => false, emitSseEvent: vi.fn(),
    contactActor: () => admin, logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() }, scheduleDeliveryOutboxPump: vi.fn(),
    classicSubTopicParent: (name: string) => name === "worker" ? parent : undefined,
    classicChannels: { getAll: () => [{ instanceName: "worker", adapterId: "fake-bot", restrictedMode: true }], getBackendByInstance: () => "claude-code", isAdmin: (id: string) => id === admin.userId },
  });
  // The Fleet's own host (its origin fold, its reading of a delivery), without the chat, the pause and the config file.
  const controller = (): SubTopicController => new SubTopicController({ ...fm.subTopicHost(), save: vi.fn(), chatLine: vi.fn(), event: vi.fn(),
    settleIdleReminder: vi.fn(), needsYouChanged: vi.fn(), lastActive: () => Date.now(), paused: () => true, pause: async () => {} });
  fm.subTopicsCtl = controller();
  const store = outbox.contactAuthorizations;
  store.inheritOrigin("child", { kind: "human", people: [who], receiptIds: [], chain: ["child"] });
  const close = (conclusion: string | null = WORDS) => fm.subTopicsCtl.finishClose("child", conclusion);
  // Exercise the retained-origin transaction directly. The room endpoint no longer offers it.
  const snapshot = () => ({ revision: store.policy("worker", "fake-generation").revision,
    originRevision: store.originRevision("worker"), generation: "fake-generation" });
  const clearStored = () => {
    store.clearOrigin("worker", snapshot(), admin, () => fm.contactGeneration("worker"),
      origin => fm.contactService().originNeedsApproval("worker", origin), () => fm.heldUpdateOrigins("worker"),
      () => fm.waitingConclusionOrigins("worker"));
    return store.origin("worker");
  };
  /** The administrator's next message, with the notes it carries, as the room's message is sent; `arrive` delivers it. */
  const nextMessage = () => {
    const notes = fm.subTopicNotesMeta("worker", "admin asks");
    const id = fm.humanReceiptPayload("worker", { type: "fleet_inbound", content: "admin asks", meta: {} },
      { platform: "discord", adapter_id: "fake-bot", user_id: admin.userId, username: "Admin", platform_message_id: "m-next", ingress: "message" }, "admin asks").meta.human_receipt_id;
    notes?.carry(`human:${id}`);
    return { text: JSON.stringify(notes?.meta ?? {}), arrive: () => {
      const row = outbox.bindHumanReceipt(id, "worker", "owned-pane", "the text as written", "fake-boot");
      expect(outbox.settleHumanReceipt(id, "worker", "owned-pane", { receipt_id: id, verification_id: row.message_id, owner_key: "owned-pane",
        wire_sha256: row.wire_sha256, mode: "idle_submit", tag: "unique-id-pane" }, "owned-pane")).toBe(true);
    } };
  };
  return { fm, store, instances, close, snapshot, clearStored, nextMessage, restart: () => { fm.subTopicsCtl = controller(); },
    needsApproval: (): boolean => fm.contactService().needsApplication("worker") };
}

it("a member's conclusion still waiting: the Clear is refused, and the message that carries it goes out under approval", async () => {
  const r = rig();
  await r.close();
  const before = r.store.origin("worker");
  expect(before?.people).toEqual([member]);
  expect(() => r.clearStored()).toThrow(ORIGIN_CONCLUSION_WAITING);
  expect(r.store.origin("worker")).toEqual(before);
  const next = r.nextMessage();
  expect(next.text).toContain(WORDS);
  expect(r.needsApproval()).toBe(true);
  expect(() => r.clearStored(), "on its way, not delivered").toThrow(ORIGIN_CONCLUSION_WAITING);
  next.arrive();
  expect(r.clearStored()).toMatchObject({ kind: "human", people: [admin] });
  expect(r.needsApproval()).toBe(true); // Even a stored admin cannot authorize a room turn.
});

it("the conclusion still counts after a restart, and when its sub-topic is deleted meanwhile", async () => {
  const r = rig();
  await r.close();
  r.restart();
  expect(() => r.clearStored()).toThrow(ORIGIN_CONCLUSION_WAITING);
  delete r.instances.child;
  expect(() => r.clearStored()).toThrow(ORIGIN_CONCLUSION_WAITING);
});

it("a stale Clear request is forbidden even for the room administrator", async () => {
  const r = rig();
  await r.close();
  const p = r.fm.contactPermissions("worker", admin);
  expect(p.originState).toBeUndefined();
  const req = Readable.from([JSON.stringify(r.snapshot())]) as unknown as IncomingMessage;
  req.method = "POST";
  const answered = new Promise<{ status: number; body: unknown }>(resolve => {
    const res = new ServerResponse(req); let status = 0;
    res.writeHead = ((code: number) => { status = code; return res; }) as typeof res.writeHead;
    res.end = ((value?: unknown) => { resolve({ status, body: JSON.parse(String(value)) }); return res; }) as typeof res.end;
    handleContactAuthorizationApi(req, res, new URL("http://localhost/ui/api/instances/worker/contact-permissions/origin-clear"), r.fm);
  });
  expect(await answered).toMatchObject({ status: 403, body: { error: "forbidden" } });
});

it("an administrator's own conclusion doesn't hold the Clear, nor a close with no conclusion", async () => {
  const own = rig(admin);
  await own.close();
  expect(own.clearStored()?.kind).toBe("human");
  const none = rig();
  none.store.inheritOrigin("worker", { kind: "human", people: [member], receiptIds: [], chain: ["worker"] });
  await none.close(null);
  expect(none.clearStored()).toMatchObject({ kind: "human", people: [admin] });
});
