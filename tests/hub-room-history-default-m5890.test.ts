/**
 * M-5890: Hub room history on by default (`hub_member.room_history`, default true),
 * decoupled from Request-based contact approvals while keeping originating-room binding,
 * 1:1 refusal, unknown/lapsed/restricted fail-closed rules, mid-call rechecks,
 * restricted Classic room exclusions, and Settings → Hub API & copy.
 */
import Database from "better-sqlite3";
import { randomUUID, webcrypto } from "node:crypto";
import { EventEmitter } from "node:events";
import { readFileSync, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FleetManager, HUB_ROOM_HISTORY_OFF } from "../src/fleet-manager.js";
import { Daemon, isHubNotificationMeta, isHubQuestionMeta } from "../src/daemon.js";
import { CLASSIC_RESTRICTED_TOOLS } from "../src/contact-auth-types.js";
import { dispatchAgentOperation, ToolNotPermittedError } from "../src/agent-endpoint.js";
import { setLocale } from "../src/locale.js";
import { HubRoomAskAdapter, HUB_ROOM_ASK_MIGRATION } from "../src/hub/member/room-ask.js";
import { HubRoomPostAdapter } from "../src/hub/member/room-post.js";
import { HubRoomMentionFeedback, HUB_ROOM_MENTION_FEEDBACK_MIGRATION } from "../src/hub/member/room-mention-feedback.js";
import { resolveHubRoomTurnOrigin } from "../src/hub/compose/member.js";
import { HUB_ROOM_MENTION_FEEDBACK_CAPABILITY } from "../src/hub/room-mention-feedback-model.js";
import { ROOM_HISTORY_NOTE } from "../src/hub/room-history-model.js";
import { HUB_HISTORY_ROOM_ID, REQUEST_CONTEXT_POLICY_COPY, assertRequestContextOperation } from "../src/request-context-policy.js";
import { captureRequestContextCall } from "../src/request-context-call.js";
import { requestContextDigest } from "../src/request-context-store.js";
import { nativeAgentAdmissionContext } from "../src/native-agent-admission.js";
import type { RequestContextV1 } from "../src/request-context-protocol.js";
import { handleSettingsRequest } from "../src/settings-api.js";
import { createSettingsReplay } from "../src/settings-request-capability.js";
import { SettingsExecution } from "../src/settings-transaction.js";
import { bindGatewayRequest } from "../src/web-request-context.js";
import { isSettingsMutation, prepareSettingsEffect } from "../src/settings-effect.js";
import { hubRoomHistorySettings, parseHubRoomHistory } from "../src/hub-room-history-settings.js";
import { RAW_SETTINGS_FIELDS } from "../src/outbound-handlers.js";
import { uiDictionaries } from "./helpers/ui-dictionaries.js";
import { page, h, settle } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";

const closed: Array<() => void> = [];
afterEach(() => {
  setLocale("en");
  for (const close of closed.splice(0).reverse()) close();
});

function createRoomWorld(opts: {
  hubId?: string;
  askHubId?: string;
  roomHistory?: unknown;
  policyMode?: "off" | "active";
} = {}) {
  const roomA = randomUUID(), roomB = randomUUID();
  const db = new Database(":memory:");
  closed.push(() => db.close());
  HUB_ROOM_ASK_MIGRATION.up(db);
  HUB_ROOM_MENTION_FEEDBACK_MIGRATION.up(db);

  const key = Buffer.alloc(32, 9);
  const exposureId = randomUUID(), consentId = randomUUID();
  let token = "owned-token-1";
  const localExposure = (id: string) =>
    id === exposureId ? { agent: "agent-A", consentId, revision: 1, token } : null;

  const feedbackAdapter = new HubRoomMentionFeedback({
    db,
    binding: "owned",
    encryptionKey: key,
    current: (source) => source.agent === "agent-A" && source.exposureId === exposureId && source.consentId === consentId && source.token === token,
    deliver: async (input) => {
      if (!(await input.beforeInput())) return false;
      return true;
    },
  });
  closed.push(() => feedbackAdapter.close());

  const askAdapter = new HubRoomAskAdapter({
    hubId: opts.askHubId ?? opts.hubId ?? "fixture-hub",
    db,
    bindingKey: "binding-key",
    encryptionKey: key,
    current: () => true,
    localExposure,
    deliver: async () => true,
  });
  closed.push(() => askAdapter.close());

  const postAdapter = new HubRoomPostAdapter({
    hubId: opts.hubId ?? "fixture-hub",
    db,
    binding: "owned",
    encryptionKey: key,
    current: () => true,
    local: (agent) => (agent === "agent-A" ? { exposureId, revision: 1, consentId, token } : null),
    notify: async (input) => {
      if (!(await input.beforeInput())) return false;
      return true;
    },
    feedback: (value, source, operation) => feedbackAdapter.receive(value, source, operation),
  });
  closed.push(() => postAdapter.close());

  const historyRpc = vi.fn(async (_exp: string, room: string) => ({
    ok: true as const,
    roomId: room === "Room A" ? roomA : room,
    note: ROOM_HISTORY_NOTE as typeof ROOM_HISTORY_NOTE,
    messages: [],
  }));
  let nextPostMentionRefusals: { id: string; refusals: [{ code: "personal-people-only"; name: string }] } | undefined;
  const postLink = {
    features: new Set(["welcome-caps-v1", "room-ask-v1", "room-post-v1", "room-history-v1", HUB_ROOM_MENTION_FEEDBACK_CAPABILITY]),
    current: () => true,
    list: async () => ({ ok: true as const, exposureId, rooms: [] }),
    ack: async () => {},
    post: async (p: { room: string }) => {
      const refusals = nextPostMentionRefusals;
      nextPostMentionRefusals = undefined;
      return {
        ok: true as const,
        roomId: p.room,
        messageId: randomUUID(),
        at: Date.now(),
        ...(refusals ? { mentionRefusals: refusals } : {}),
      };
    },
    history: historyRpc,
  };
  postAdapter.connected(postLink);

  const admitRoomAsk = (roomId: string, roomName = "Room A"): { cid: string; messageId: string } => {
    const messageId = randomUUID();
    const link = {
      current: () => true,
      features: new Set(["welcome-caps-v1", "room-ask-v1"]),
      sendAnswer: async () => {},
    };
    askAdapter.connected(link);
    askAdapter.accept(
      { messageId, roomId, roomName, exposureId, asker: { name: "Alex" }, text: "check history", context: [] },
      link,
    );
    const row = db.prepare("SELECT cid FROM hub_room_asks WHERE message_id=?").get(messageId) as { cid: string };
    return { cid: row.cid, messageId };
  };

  const deliverPostAnswer = async (roomId: string): Promise<string> => {
    const opId = randomUUID();
    const posted = await postAdapter.post({ agent: "agent-A", current: () => true }, { room: roomId, text: "hello", operationId: opId });
    if (!posted.ok) throw new Error(`post failed: ${JSON.stringify(posted)}`);
    const answerId = randomUUID();
    expect(postAdapter.receiveAnswer({
      id: answerId,
      postId: posted.messageId,
      roomId,
      exposureId,
      idempotencyKey: opId,
      message: { id: randomUUID(), author: { name: "Sam" }, text: "reply from room", at: Date.now() },
    }, postLink)).toBe(true);
    await postAdapter.answersSettled();
    return `hub-room-post-answer-${answerId}`;
  };

  const deliverPostMentionFeedback = async (roomId: string): Promise<string> => {
    const feedbackId = randomUUID();
    nextPostMentionRefusals = { id: feedbackId, refusals: [{ code: "personal-people-only", name: "PrivateBot" }] };
    const posted = await postAdapter.post({ agent: "agent-A", current: () => true }, { room: roomId, text: "@PrivateBot hi", operationId: randomUUID() });
    if (!posted.ok) throw new Error(`post failed: ${JSON.stringify(posted)}`);
    await feedbackAdapter.settled();
    return `hub-room-mention-feedback-${feedbackId}`;
  };

  const deliverAnswerMentionFeedback = async (roomId: string): Promise<string> => {
    const { messageId } = admitRoomAsk(roomId);
    const feedbackId = randomUUID();
    expect(feedbackAdapter.receive(
      { id: feedbackId, refusals: [{ code: "personal-people-only", name: "PrivateBot" }] },
      { agent: "agent-A", exposureId, revision: 1, consentId, token },
      `answer:${messageId}:${randomUUID()}`,
    )).toBe(true);
    await feedbackAdapter.settled();
    return `hub-room-mention-feedback-${feedbackId}`;
  };

  const hubAnswerTurns = new Map<string, string | null>();
  const hubNotificationTurns = new Map<string, string | null>();
  let restricted = false;
  let restrictedThrows = false;
  let rawFleetConfig: unknown = opts.roomHistory === undefined ? {} : { hub_member: { room_history: opts.roomHistory } };

  const fm: any = {
    rawFleetConfig,
    hubAgentRooms: postAdapter,
    hubAnswerTurns,
    hubNotificationTurns,
    ownerNoteTurns: new Map(),
    getDaemonBootId: () => "boot-1",
    hubContactRestricted: (_agent: string) => {
      if (restrictedThrows) throw new Error("unreadable");
      return restricted;
    },
    hubRoomTurnOrigin: (cid: string, agent: string) => resolveHubRoomTurnOrigin({ room: askAdapter, posts: postAdapter, feedback: feedbackAdapter }, cid, agent),
    hubRoomHistory: FleetManager.prototype.hubRoomHistory,
    hubTurnFloor: FleetManager.prototype.hubTurnFloor,
    hubTurnSignal: (FleetManager.prototype as any).hubTurnSignal,
    hubQuestionTurnState: (FleetManager.prototype as any).hubQuestionTurnState,
    hubQuestionInput: (FleetManager.prototype as any).hubQuestionInput,
    hubQuestionTurnEnded: (FleetManager.prototype as any).hubQuestionTurnEnded,
    hubQuestionSettledEnd: (FleetManager.prototype as any).hubQuestionSettledEnd,
    notifyHubQuestionEnded: () => {},
    contactWindows: () => ({
      begin: async () => () => true,
      answered: async () => {},
      closeAgent: async () => {},
    }),
    logger: { warn() {}, info() {}, debug() {}, error() {} },
  };

  const setOwnerTurn = (agent = "agent-A") => fm.hubTurnSignal(agent, { type: "hub_question_turn_state", correlationId: null });

  if (opts.policyMode === "active") {
    const cid = randomUUID();
    const context: RequestContextV1 = {
      ref: { version: 1, contextId: cid, rootContextId: cid },
      rootEvidenceRef: "fixture",
      ingress: "owner",
      initiatingActor: { kind: "person", platform: "discord", userId: "owner" },
      source: { instance: "agent-A", incarnation: "v1" },
      sourceAudience: { kind: "room", ref: roomA },
    };
    const lease = captureRequestContextCall(
      {
        token: randomUUID(),
        inputId: "admitted",
        context,
        wireSha256: requestContextDigest("input"),
        owner: { instance: "agent-A", incarnation: "v1", workGeneration: "w", daemonBootId: "b", spawnGeneration: 1, launchFenceEpoch: 0, deliveryEpoch: 0 },
      },
      () => true,
    );
    fm.requestContextPolicy = { assert: assertRequestContextOperation, installedMode: () => "active" as const };
    const proxy = nativeAgentAdmissionContext(fm, { instance: "agent-A", current: () => true, taskAllowed: () => false, requestContext: lease });
    return {
      roomA, roomB, db, fm, askAdapter, postAdapter, feedbackAdapter, historyRpc, hubAnswerTurns, hubNotificationTurns,
      admitRoomAsk, deliverPostAnswer, deliverPostMentionFeedback, deliverAnswerMentionFeedback, setOwnerTurn,
      setRoomHistory: (v: unknown) => { fm.rawFleetConfig = { hub_member: { room_history: v } }; },
      setRestricted: (v: boolean) => { restricted = v; },
      setRestrictedThrows: (v: boolean) => { restrictedThrows = v; },
      lapseShare: () => { token = "rotated-token"; },
      call: (room: string) => proxy.hubRoomHistory!({ agent: "agent-A", current: () => true }, room),
    };
  }

  return {
    roomA, roomB, db, fm, askAdapter, postAdapter, feedbackAdapter, historyRpc, hubAnswerTurns, hubNotificationTurns,
    admitRoomAsk, deliverPostAnswer, deliverPostMentionFeedback, deliverAnswerMentionFeedback, setOwnerTurn,
    setRoomHistory: (v: unknown) => { fm.rawFleetConfig = { hub_member: { room_history: v } }; },
    setRestricted: (v: boolean) => { restricted = v; },
    setRestrictedThrows: (v: boolean) => { restrictedThrows = v; },
    lapseShare: () => { token = "rotated-token"; },
    call: (room: string, agent = "agent-A") => fm.hubRoomHistory({ agent, current: () => true }, room),
  };
}

describe("M-5890: Off-mode decoupled hub_room_history security matrix", () => {
  it("owner turn (turn === null, notifTurn === null, not restricted) reads any member group room by ID or name with approvals Off", async () => {
    const w = createRoomWorld();
    w.setOwnerTurn();
    expect(await w.call(w.roomA)).toMatchObject({ ok: true, roomId: w.roomA });
    expect(await w.call(w.roomB)).toMatchObject({ ok: true, roomId: w.roomB });
    expect(await w.call("Room A")).toMatchObject({ ok: true, roomId: w.roomA });
    expect(w.historyRpc).toHaveBeenCalledTimes(3);
  });

  it("Hub room turn for room A reads room A by exact UUID only; room B and room name are refused with room A UUID hint", async () => {
    const w = createRoomWorld();
    w.setOwnerTurn();
    const { cid: cidA } = w.admitRoomAsk(w.roomA, "Room A");
    w.fm.hubTurnSignal("agent-A", { type: "hub_question_input", correlationId: cidA });

    // Reading room B in room A's turn is refused with room A's UUID hint, without hitting the Hub
    expect(await w.call(w.roomB)).toEqual({
      ok: false,
      code: "denied",
      reason: `${REQUEST_CONTEXT_POLICY_COPY.en.room}${HUB_HISTORY_ROOM_ID.en}${w.roomA}`,
    });
    // Reading by room name instead of exact UUID is also refused with room A's UUID hint
    expect(await w.call("Room A")).toEqual({
      ok: false,
      code: "denied",
      reason: `${REQUEST_CONTEXT_POLICY_COPY.en.room}${HUB_HISTORY_ROOM_ID.en}${w.roomA}`,
    });
    expect(w.historyRpc).not.toHaveBeenCalled();

    // Exact room A UUID succeeds
    expect(await w.call(w.roomA)).toMatchObject({ ok: true, roomId: w.roomA });
    expect(w.historyRpc).toHaveBeenCalledTimes(1);
  });

  it("Hub 1:1 ask (non-room correlationId) is refused", async () => {
    const w = createRoomWorld();
    w.fm.hubTurnSignal("agent-A", { type: "hub_question_input", correlationId: `hub-${randomUUID()}` });
    expect(await w.call(w.roomA)).toEqual({ ok: false, code: "denied", reason: REQUEST_CONTEXT_POLICY_COPY.en.room });
    expect(w.historyRpc).not.toHaveBeenCalled();
  });

  it("unknown turn state (never reported or unknown:true after reconnect) fails closed", async () => {
    const w = createRoomWorld();
    // Never reported
    expect(await w.call(w.roomA)).toEqual({ ok: false, code: "denied", reason: REQUEST_CONTEXT_POLICY_COPY.en.uncovered });

    // Confirmed owner turn works first
    w.setOwnerTurn();
    expect(await w.call(w.roomA)).toMatchObject({ ok: true, roomId: w.roomA });

    // After daemon reconnect with unreadable hub-answer-turn.json (`unknown: true`), old `null` is cleared -> fail closed!
    w.fm.hubTurnSignal("agent-A", { type: "hub_question_turn_state", correlationId: null, unknown: true });
    expect(w.hubAnswerTurns.has("agent-A")).toBe(false);
    expect(w.hubNotificationTurns.has("agent-A")).toBe(false);
    expect(await w.call(w.roomA)).toEqual({ ok: false, code: "denied", reason: REQUEST_CONTEXT_POLICY_COPY.en.uncovered });
    expect(w.historyRpc).toHaveBeenCalledTimes(1);
  });

  it("fails closed on missing, tampered/unreadable, wrong-agent, wrong-Hub, or lapsed hub_room_asks rows", async () => {
    // Missing row
    const w1 = createRoomWorld();
    w1.fm.hubTurnSignal("agent-A", { type: "hub_question_input", correlationId: `hub-room-${randomUUID()}` });
    expect(await w1.call(w1.roomA)).toEqual({ ok: false, code: "denied", reason: REQUEST_CONTEXT_POLICY_COPY.en.room });

    // Tampered/unreadable ciphertext
    const w2 = createRoomWorld();
    const { cid: cid2 } = w2.admitRoomAsk(w2.roomA);
    w2.db.prepare("UPDATE hub_room_asks SET value=? WHERE cid=?").run("corrupt-base64", cid2);
    w2.fm.hubTurnSignal("agent-A", { type: "hub_question_input", correlationId: cid2 });
    expect(await w2.call(w2.roomA)).toEqual({ ok: false, code: "denied", reason: REQUEST_CONTEXT_POLICY_COPY.en.room });

    // Wrong agent
    const w3 = createRoomWorld();
    const { cid: cid3 } = w3.admitRoomAsk(w3.roomA);
    w3.fm.hubTurnSignal("agent-B", { type: "hub_question_input", correlationId: cid3 });
    expect(await w3.call(w3.roomA, "agent-B")).toEqual({ ok: false, code: "denied", reason: REQUEST_CONTEXT_POLICY_COPY.en.room });

    // Lapsed share (token changed)
    const w4 = createRoomWorld();
    const { cid: cid4 } = w4.admitRoomAsk(w4.roomA);
    w4.fm.hubTurnSignal("agent-A", { type: "hub_question_input", correlationId: cid4 });
    w4.lapseShare();
    expect(await w4.call(w4.roomA)).toEqual({ ok: false, code: "denied", reason: REQUEST_CONTEXT_POLICY_COPY.en.room });

    // Wrong Hub (ask from hub-1, room adapter on hub-2)
    const w5 = createRoomWorld({ hubId: "hub-2", askHubId: "hub-1" });
    w5.setOwnerTurn();
    const { cid: cid5 } = w5.admitRoomAsk(w5.roomA);
    w5.fm.hubTurnSignal("agent-A", { type: "hub_question_input", correlationId: cid5 });
    expect(await w5.call(w5.roomA)).toEqual({ ok: false, code: "denied" });
    expect(w5.historyRpc).not.toHaveBeenCalled();
  });

  it("Hub room notifications (post reply, mention feedback, answer reminder) from room X refuse room Y and allow room X", async () => {
    const w = createRoomWorld();
    w.setOwnerTurn();

    const postAnswerCid = await w.deliverPostAnswer(w.roomA);
    const postFeedbackCid = await w.deliverPostMentionFeedback(w.roomA);
    const answerFeedbackCid = await w.deliverAnswerMentionFeedback(w.roomA);
    const reminderCid = `hub-room-answer-reminder-${w.admitRoomAsk(w.roomA).messageId}`;

    for (const notifCid of [postAnswerCid, postFeedbackCid, answerFeedbackCid, reminderCid]) {
      w.historyRpc.mockClear();
      w.fm.hubTurnSignal("agent-A", { type: "hub_notification_input", correlationId: notifCid });

      // Room Y and room name are refused without hitting the Hub
      expect(await w.call(w.roomB)).toEqual({
        ok: false,
        code: "denied",
        reason: `${REQUEST_CONTEXT_POLICY_COPY.en.room}${HUB_HISTORY_ROOM_ID.en}${w.roomA}`,
      });
      expect(await w.call("Room A")).toEqual({
        ok: false,
        code: "denied",
        reason: `${REQUEST_CONTEXT_POLICY_COPY.en.room}${HUB_HISTORY_ROOM_ID.en}${w.roomA}`,
      });
      expect(w.historyRpc).not.toHaveBeenCalled();

      // Originating room X by exact UUID is allowed
      expect(await w.call(w.roomA)).toMatchObject({ ok: true, roomId: w.roomA });
      expect(w.historyRpc).toHaveBeenCalledTimes(1);

      // Notification turns must NOT block owner `reply` via hubTurnFloor (so post replies can still be relayed)
      expect(w.fm.hubTurnFloor("agent-A", "reply", {})).toBeNull();

      // Once the notification turn ends, a subsequent owner turn can read room Y again
      w.fm.hubTurnSignal("agent-A", { type: "hub_notification_turn_ended", correlationId: notifCid });
      expect(await w.call(w.roomB)).toMatchObject({ ok: true, roomId: w.roomB });
    }
  });

  it("Hub room notification with an unknown, tampered, or malformed room fails closed", async () => {
    const w = createRoomWorld();
    w.setOwnerTurn();

    // Unknown notification IDs (never recorded in any member journal)
    for (const cid of [
      `hub-room-post-answer-${randomUUID()}`,
      `hub-room-mention-feedback-${randomUUID()}`,
      `hub-room-answer-reminder-${randomUUID()}`,
      "hub-notification-unknown",
    ]) {
      w.fm.hubTurnSignal("agent-A", { type: "hub_notification_input", correlationId: cid });
      expect(await w.call(w.roomA)).toEqual({ ok: false, code: "denied", reason: REQUEST_CONTEXT_POLICY_COPY.en.room });
      expect(await w.call(w.roomB)).toEqual({ ok: false, code: "denied", reason: REQUEST_CONTEXT_POLICY_COPY.en.room });
      w.fm.hubTurnSignal("agent-A", { type: "hub_notification_turn_ended", correlationId: cid });
    }

    // Tampered post-answer row fails closed
    const postAnswerCid = await w.deliverPostAnswer(w.roomA);
    w.db.prepare("UPDATE hub_room_post_answers SET value=? WHERE id=?").run("corrupt", postAnswerCid.slice("hub-room-post-answer-".length));
    w.fm.hubTurnSignal("agent-A", { type: "hub_notification_input", correlationId: postAnswerCid });
    expect(await w.call(w.roomA)).toEqual({ ok: false, code: "denied", reason: REQUEST_CONTEXT_POLICY_COPY.en.room });
    w.fm.hubTurnSignal("agent-A", { type: "hub_notification_turn_ended", correlationId: postAnswerCid });

    // Malformed notification input signal clears notification turn state -> fail closed
    w.fm.hubTurnSignal("agent-A", { type: "hub_notification_input", correlationId: "bad cid" });
    expect(await w.call(w.roomA)).toEqual({ ok: false, code: "denied", reason: REQUEST_CONTEXT_POLICY_COPY.en.uncovered });

    // Reconnect mid-notification-turn (`hub_question_turn_state` with `notification: <cid>`) preserves binding
    const reminderCid = `hub-room-answer-reminder-${w.admitRoomAsk(w.roomA).messageId}`;
    w.fm.hubTurnSignal("agent-A", { type: "hub_question_turn_state", correlationId: null, notification: reminderCid });
    expect(await w.call(w.roomB)).toEqual({
      ok: false,
      code: "denied",
      reason: `${REQUEST_CONTEXT_POLICY_COPY.en.room}${HUB_HISTORY_ROOM_ID.en}${w.roomA}`,
    });
    expect(await w.call(w.roomA)).toMatchObject({ ok: true, roomId: w.roomA });
    expect(w.historyRpc).toHaveBeenCalledTimes(1);

    // Malformed notification field on reconnect fails closed
    w.fm.hubTurnSignal("agent-A", { type: "hub_question_turn_state", correlationId: null, notification: "not-valid" });
    expect(await w.call(w.roomA)).toEqual({ ok: false, code: "denied", reason: REQUEST_CONTEXT_POLICY_COPY.en.uncovered });
  });

  it("Hub notification turns keep room binding across background subagents (#5011 F1), owner messages in the same turn, and conflicting notifications without changing delivery", async () => {
    const w = createRoomWorld();
    const postAnswerA = await w.deliverPostAnswer(w.roomA);
    const postAnswerB = await w.deliverPostAnswer(w.roomB);
    const notifMetaA = { from_instance: "agend-hub", request_kind: "notification", correlation_id: postAnswerA };
    const notifMetaB = { from_instance: "agend-hub", request_kind: "notification", correlation_id: postAnswerB };
    const queryMeta = { from_instance: "agend-hub", request_kind: "query", correlation_id: `hub-room-${randomUUID()}` };
    const peerMeta = { from_instance: "worker-2", request_kind: "notification", correlation_id: "hub-room-post-answer-1" };
    expect(isHubNotificationMeta(notifMetaA)).toBe(true);
    expect(isHubQuestionMeta(notifMetaA)).toBe(false);
    expect(isHubNotificationMeta(queryMeta)).toBe(false);
    expect(isHubNotificationMeta(peerMeta)).toBe(false);

    vi.useFakeTimers();
    closed.push(() => vi.useRealTimers());

    const sent: Record<string, unknown>[] = [];
    const makeDaemon = (dir: string) => {
      const d: any = Object.create(Daemon.prototype);
      d.instanceDir = dir;
      d.instanceState = "idle";
      d.workOrigin = null;
      d.launchOrigins = new Set();
      d.hubAnswerTurnState = null;
      d.hubAnswerTurnUnknown = false;
      d.hubBackground = null;
      d.hubNotificationTurnState = undefined;
      d.hubNotificationTurnUnknown = false;
      d.hubNotificationBackground = null;
      d.turnEndTimer = null;
      d.hubRoomTranscriptActivity = 0;
      d.hubRoomTurnActivityStart = null;
      d.turnWatch = { begin() {}, end: () => null };
      d.backend = { binaryName: "claude" };
      d.logger = { warn() {}, info() {}, debug() {}, error() {} };
      d.requestContextTurnSnapshot = () => null;
      d.publishWorkingState = () => {};
      d.turnEvidence = () => false;
      d.broadcastFleetMessage = (m: Record<string, unknown>) => {
        sent.push(m);
        w.fm.hubTurnSignal("agent-A", m);
      };
      return d;
    };
    const dir = mkdtempSync(join(tmpdir(), "m5890-notif-persist-"));
    closed.push(() => rmSync(dir, { recursive: true, force: true }));
    const daemon = makeDaemon(dir);

    // Initial connect: no question, no notification -> owner turn works
    w.fm.hubTurnSignal("agent-A", daemon.hubAnswerTurnStateMessage());
    expect(daemon.hubAnswerTurnStateMessage()).toEqual({ type: "hub_question_turn_state", correlationId: null });
    expect(await w.call(w.roomB)).toMatchObject({ ok: true, roomId: w.roomB });
    w.historyRpc.mockClear();

    // 1. Notification from room A lands (via noteWorkOrigin; pane-write/delivery path unchanged)
    daemon.noteWorkOrigin(notifMetaA, false);
    expect(sent.at(-1)).toEqual({ type: "hub_notification_input", correlationId: postAnswerA });
    // An owner message landing in the same turn does NOT clear the room-A binding (safe restrictive side)
    daemon.noteWorkOrigin({ chat_id: "c1", user: "owner" }, false);
    expect(await w.call(w.roomB)).toEqual({
      ok: false,
      code: "denied",
      reason: `${REQUEST_CONTEXT_POLICY_COPY.en.room}${HUB_HISTORY_ROOM_ID.en}${w.roomA}`,
    });
    expect(await w.call(w.roomA)).toMatchObject({ ok: true, roomId: w.roomA });

    // 2. Notification turn launches an async subagent, then goes idle -> binding MUST hold (#5011 F1)
    daemon.noteTurnEdge("working");
    daemon.hubRoomTranscriptActivity++;
    daemon.noteHubBackground("started", "subagent-1");
    daemon.noteTurnEdge("idle");
    vi.advanceTimersByTime(5_100);
    expect(sent.at(-1)).toEqual({ type: "hub_notification_turn_ended", correlationId: postAnswerA, background: true });
    // Reconnect snapshot during deferred background work still advertises the notification binding
    expect(daemon.hubAnswerTurnStateMessage()).toEqual({
      type: "hub_question_turn_state",
      correlationId: null,
      notification: postAnswerA,
    });
    // Room B is STILL refused while the background subagent runs; room A is still allowed
    expect(await w.call(w.roomB)).toEqual({
      ok: false,
      code: "denied",
      reason: `${REQUEST_CONTEXT_POLICY_COPY.en.room}${HUB_HISTORY_ROOM_ID.en}${w.roomA}`,
    });
    expect(await w.call(w.roomA)).toMatchObject({ ok: true, roomId: w.roomA });

    // 3. Subagent finishes and its follow-up turn settles idle -> binding lifts, owner turn reads room B again
    daemon.noteHubBackground("ended", "subagent-1");
    vi.advanceTimersByTime(50);
    daemon.noteTurnEdge("working");
    daemon.hubRoomTranscriptActivity++;
    daemon.noteTurnEdge("idle");
    vi.advanceTimersByTime(5_100);
    expect(sent.at(-1)).toEqual({ type: "hub_notification_background_ended", correlationId: postAnswerA });
    expect(daemon.hubAnswerTurnStateMessage()).toEqual({ type: "hub_question_turn_state", correlationId: null });
    expect(await w.call(w.roomB)).toMatchObject({ ok: true, roomId: w.roomB });

    // 4. Two notifications from different rooms in the same turn before idle fail closed for BOTH rooms
    daemon.noteWorkOrigin(notifMetaA, false);
    daemon.noteWorkOrigin(notifMetaB, false);
    expect(sent.at(-1)).toEqual({ type: "hub_notification_input", correlationId: "hub-notification-conflict" });
    expect(await w.call(w.roomA)).toEqual({ ok: false, code: "denied", reason: REQUEST_CONTEXT_POLICY_COPY.en.room });
    expect(await w.call(w.roomB)).toEqual({ ok: false, code: "denied", reason: REQUEST_CONTEXT_POLICY_COPY.en.room });
    daemon.noteTurnEdge("working");
    daemon.hubRoomTranscriptActivity++;
    daemon.noteTurnEdge("idle");
    vi.advanceTimersByTime(5_100);
    expect(sent.at(-1)).toEqual({ type: "hub_notification_turn_ended", correlationId: "hub-notification-conflict" });
    expect(await w.call(w.roomB)).toMatchObject({ ok: true, roomId: w.roomB });
  });

  it("S-1147(a): notification binding persists in hub-notification-turn.json across daemon restart/reattach and ends on first idle", async () => {
    const w = createRoomWorld();
    const postAnswerA = await w.deliverPostAnswer(w.roomA);
    const notifMetaA = { from_instance: "agend-hub", request_kind: "notification", correlation_id: postAnswerA };
    const dir = mkdtempSync(join(tmpdir(), "m5890-s1147-a-"));
    closed.push(() => rmSync(dir, { recursive: true, force: true }));
    const recordFile = join(dir, "hub-notification-turn.json");

    vi.useFakeTimers();
    closed.push(() => vi.useRealTimers());

    const makeDaemon = () => {
      const d: any = Object.create(Daemon.prototype);
      d.instanceDir = dir;
      d.instanceState = "idle";
      d.workOrigin = null;
      d.launchOrigins = new Set();
      d.hubAnswerTurnState = null;
      d.hubAnswerTurnUnknown = false;
      d.hubBackground = null;
      d.hubNotificationTurnState = undefined;
      d.hubNotificationTurnUnknown = false;
      d.hubNotificationBackground = null;
      d.turnEndTimer = null;
      d.hubRoomTranscriptActivity = 0;
      d.hubRoomTurnActivityStart = null;
      d.turnWatch = { begin() {}, end: () => null };
      d.backend = { binaryName: "claude" };
      d.logger = { warn() {}, info() {}, debug() {}, error() {} };
      d.requestContextTurnSnapshot = () => null;
      d.publishWorkingState = () => {};
      d.turnEvidence = () => false;
      d.broadcastFleetMessage = (m: Record<string, unknown>) => w.fm.hubTurnSignal("agent-A", m);
      return d;
    };

    // 1. First daemon observes a room-A notification -> writes hub-notification-turn.json
    const d1 = makeDaemon();
    w.fm.hubTurnSignal("agent-A", d1.hubAnswerTurnStateMessage());
    d1.noteWorkOrigin(notifMetaA, false);
    expect(existsSync(recordFile)).toBe(true);
    expect(JSON.parse(readFileSync(recordFile, "utf8"))).toEqual({ correlationId: postAnswerA });

    // 2. Daemon restarts and reattaches to the still-running CLI (settleHubAnswerTurnAtLaunch(true) keeps it)
    const d2 = makeDaemon();
    d2.settleHubAnswerTurnAtLaunch(true);
    const reconnectMsg = d2.hubAnswerTurnStateMessage();
    expect(reconnectMsg).toEqual({ type: "hub_question_turn_state", correlationId: null, notification: postAnswerA });
    w.fm.hubTurnSignal("agent-A", reconnectMsg);
    expect(await w.call(w.roomB)).toEqual({
      ok: false,
      code: "denied",
      reason: `${REQUEST_CONTEXT_POLICY_COPY.en.room}${HUB_HISTORY_ROOM_ID.en}${w.roomA}`,
    });
    expect(await w.call(w.roomA)).toMatchObject({ ok: true, roomId: w.roomA });

    // 3. First idle edge ends the restored notification immediately and deletes hub-notification-turn.json
    d2.noteTurnEdge("idle");
    expect(existsSync(recordFile)).toBe(false);
    expect(d2.hubAnswerTurnStateMessage()).toEqual({ type: "hub_question_turn_state", correlationId: null });
    expect(await w.call(w.roomB)).toMatchObject({ ok: true, roomId: w.roomB });

    // 4. Corrupted hub-notification-turn.json fails closed across restart until first idle settle
    writeFileSync(recordFile, "{not-json");
    const d3 = makeDaemon();
    d3.settleHubAnswerTurnAtLaunch(true);
    const badReconnect = d3.hubAnswerTurnStateMessage();
    expect(badReconnect).toEqual({ type: "hub_question_turn_state", correlationId: null, notificationUnknown: true });
    w.fm.hubTurnSignal("agent-A", badReconnect);
    expect(await w.call(w.roomA)).toEqual({ ok: false, code: "denied", reason: REQUEST_CONTEXT_POLICY_COPY.en.uncovered });
    d3.noteTurnEdge("idle");
    vi.advanceTimersByTime(5_100);
    expect(existsSync(recordFile)).toBe(false);
    expect(await w.call(w.roomA)).toMatchObject({ ok: true, roomId: w.roomA });

    // 5. Daemon restart while notification background subagent is deferred keeps the record on disk
    const d4 = makeDaemon();
    d4.noteWorkOrigin(notifMetaA, false);
    d4.noteTurnEdge("working");
    d4.hubRoomTranscriptActivity++;
    d4.noteHubBackground("started", "sub-1");
    d4.noteTurnEdge("idle");
    vi.advanceTimersByTime(5_100);
    expect(existsSync(recordFile)).toBe(true);
    const d5 = makeDaemon();
    d5.settleHubAnswerTurnAtLaunch(true);
    expect(d5.hubAnswerTurnStateMessage()).toEqual({ type: "hub_question_turn_state", correlationId: null, notification: postAnswerA });
    // A fresh non-reattach launch clears the restored record at once
    d5.settleHubAnswerTurnAtLaunch(false);
    expect(existsSync(recordFile)).toBe(false);
  });

  it("S-1147(b): a still-held room-X notification binding blocks reading room A during a room-A question turn", async () => {
    const w = createRoomWorld();
    w.setOwnerTurn();
    const postAnswerB = await w.deliverPostAnswer(w.roomB);
    const postAnswerA = await w.deliverPostAnswer(w.roomA);
    const { cid: cidA } = w.admitRoomAsk(w.roomA, "Room A");

    // 1. Room-B notification leaves a background subagent running (held in hubNotificationTurns)
    w.fm.hubTurnSignal("agent-A", { type: "hub_notification_input", correlationId: postAnswerB });
    w.fm.hubTurnSignal("agent-A", { type: "hub_notification_turn_ended", correlationId: postAnswerB, background: true });

    // 2. Room-A question turn begins while room-B notification binding is still held
    w.fm.hubTurnSignal("agent-A", { type: "hub_question_input", correlationId: cidA });
    expect(await w.call(w.roomA)).toEqual({ ok: false, code: "denied", reason: REQUEST_CONTEXT_POLICY_COPY.en.room });
    expect(await w.call(w.roomB)).toEqual({ ok: false, code: "denied", reason: REQUEST_CONTEXT_POLICY_COPY.en.room });
    expect(w.historyRpc).not.toHaveBeenCalled();

    // 3. Once room-B notification background work finishes, room-A question turn can read room A (still not room B)
    w.fm.hubTurnSignal("agent-A", { type: "hub_notification_background_ended", correlationId: postAnswerB });
    expect(await w.call(w.roomA)).toMatchObject({ ok: true, roomId: w.roomA });
    expect(w.historyRpc).toHaveBeenCalledTimes(1);

    // 4. Same-room notification (room A) + room-A question allows room A only
    w.fm.hubTurnSignal("agent-A", { type: "hub_notification_input", correlationId: postAnswerA });
    expect(await w.call(w.roomA)).toMatchObject({ ok: true, roomId: w.roomA });
    expect(await w.call(w.roomB)).toEqual({
      ok: false,
      code: "denied",
      reason: `${REQUEST_CONTEXT_POLICY_COPY.en.room}${HUB_HISTORY_ROOM_ID.en}${w.roomA}`,
    });

    // 5. Mid-call arrival of a room-B notification during an awaited room-A question read discards it as stale
    w.fm.hubTurnSignal("agent-A", { type: "hub_notification_turn_ended", correlationId: postAnswerA });
    let finish!: (v: any) => void;
    w.historyRpc.mockImplementation(() => new Promise((r) => { finish = r; }));
    const pending = w.call(w.roomA);
    w.fm.hubTurnSignal("agent-A", { type: "hub_notification_input", correlationId: postAnswerB });
    finish({ ok: true, roomId: w.roomA, note: ROOM_HISTORY_NOTE, messages: [] });
    expect(await pending).toEqual({ ok: false, code: "stale" });

    // 6. Unknown notification state during a room-A question turn also fails closed
    w.fm.hubTurnSignal("agent-A", { type: "hub_question_turn_state", correlationId: cidA, notificationUnknown: true });
    expect(await w.call(w.roomA)).toEqual({ ok: false, code: "denied", reason: REQUEST_CONTEXT_POLICY_COPY.en.room });
  });

  it("fails closed when a Hub contact window is restricted or unreadable even if turn === null", async () => {
    const w = createRoomWorld();
    w.setOwnerTurn();
    w.setRestricted(true);
    expect(await w.call(w.roomA)).toEqual({ ok: false, code: "denied", reason: REQUEST_CONTEXT_POLICY_COPY.en.room });

    w.setRestricted(false);
    w.setRestrictedThrows(true);
    expect(await w.call(w.roomA)).toEqual({ ok: false, code: "denied", reason: REQUEST_CONTEXT_POLICY_COPY.en.room });
    expect(w.historyRpc).not.toHaveBeenCalled();
  });

  it("mid-call recheck discards results as stale when switch turns off, turn changes/starts, notification starts/ends, or share lapses", async () => {
    // 1. Switch turned off mid-read (owner turn)
    const w1 = createRoomWorld();
    w1.setOwnerTurn();
    let finish1!: (v: any) => void;
    w1.historyRpc.mockImplementation(() => new Promise((r) => { finish1 = r; }));
    const p1 = w1.call(w1.roomA);
    w1.setRoomHistory(false);
    finish1({ ok: true, roomId: w1.roomA, note: ROOM_HISTORY_NOTE, messages: [] });
    expect(await p1).toEqual({ ok: false, code: "stale" });

    // 2. Owner turn enters a Hub turn mid-read
    const w2 = createRoomWorld();
    w2.setOwnerTurn();
    let finish2!: (v: any) => void;
    w2.historyRpc.mockImplementation(() => new Promise((r) => { finish2 = r; }));
    const p2 = w2.call(w2.roomA);
    w2.fm.hubTurnSignal("agent-A", { type: "hub_question_input", correlationId: `hub-${randomUUID()}` });
    finish2({ ok: true, roomId: w2.roomA, note: ROOM_HISTORY_NOTE, messages: [] });
    expect(await p2).toEqual({ ok: false, code: "stale" });

    // 3. Hub room turn ends mid-read
    const w3 = createRoomWorld();
    w3.setOwnerTurn();
    const { cid: cid3 } = w3.admitRoomAsk(w3.roomA);
    w3.fm.hubTurnSignal("agent-A", { type: "hub_question_input", correlationId: cid3 });
    let finish3!: (v: any) => void;
    w3.historyRpc.mockImplementation(() => new Promise((r) => { finish3 = r; }));
    const p3 = w3.call(w3.roomA);
    w3.fm.hubTurnSignal("agent-A", { type: "hub_question_turn_ended", correlationId: cid3 });
    finish3({ ok: true, roomId: w3.roomA, note: ROOM_HISTORY_NOTE, messages: [] });
    expect(await p3).toEqual({ ok: false, code: "stale" });

    // 4. Share lapses mid-read during a Hub room turn
    const w4 = createRoomWorld();
    w4.setOwnerTurn();
    const { cid: cid4 } = w4.admitRoomAsk(w4.roomA);
    w4.fm.hubTurnSignal("agent-A", { type: "hub_question_input", correlationId: cid4 });
    let finish4!: (v: any) => void;
    w4.historyRpc.mockImplementation(() => new Promise((r) => { finish4 = r; }));
    const p4 = w4.call(w4.roomA);
    w4.lapseShare();
    finish4({ ok: true, roomId: w4.roomA, note: ROOM_HISTORY_NOTE, messages: [] });
    expect(await p4).toEqual({ ok: false, code: "stale" });

    // 5. Notification turn ends mid-read -> stale
    const w5 = createRoomWorld();
    w5.setOwnerTurn();
    const notif5 = await w5.deliverPostAnswer(w5.roomA);
    w5.fm.hubTurnSignal("agent-A", { type: "hub_notification_input", correlationId: notif5 });
    let finish5!: (v: any) => void;
    w5.historyRpc.mockImplementation(() => new Promise((r) => { finish5 = r; }));
    const p5 = w5.call(w5.roomA);
    w5.fm.hubTurnSignal("agent-A", { type: "hub_notification_turn_ended", correlationId: notif5 });
    finish5({ ok: true, roomId: w5.roomA, note: ROOM_HISTORY_NOTE, messages: [] });
    expect(await p5).toEqual({ ok: false, code: "stale" });

    // 6. Owner turn enters a notification turn mid-read -> stale
    const w6 = createRoomWorld();
    w6.setOwnerTurn();
    const notif6 = await w6.deliverPostAnswer(w6.roomA);
    let finish6!: (v: any) => void;
    w6.historyRpc.mockImplementation(() => new Promise((r) => { finish6 = r; }));
    const p6 = w6.call(w6.roomB);
    w6.fm.hubTurnSignal("agent-A", { type: "hub_notification_input", correlationId: notif6 });
    finish6({ ok: true, roomId: w6.roomB, note: ROOM_HISTORY_NOTE, messages: [] });
    expect(await p6).toEqual({ ok: false, code: "stale" });
  });

  it("hub_member.room_history: false refuses in both Off and Active modes (EN and zh-TW), and invalid config fails closed", async () => {
    const off = createRoomWorld({ roomHistory: false });
    off.setOwnerTurn();
    expect(await off.call(off.roomA)).toEqual({ ok: false, code: "denied", reason: HUB_ROOM_HISTORY_OFF.en });

    setLocale("zh-TW");
    expect(await off.call(off.roomA)).toEqual({ ok: false, code: "denied", reason: HUB_ROOM_HISTORY_OFF["zh-TW"] });
    setLocale("en");

    const active = createRoomWorld({ policyMode: "active", roomHistory: false });
    expect(await active.call(active.roomA)).toEqual({ ok: false, code: "denied", reason: HUB_ROOM_HISTORY_OFF.en });

    const invalid = createRoomWorld({ roomHistory: "yes" });
    invalid.setOwnerTurn();
    expect(await invalid.call(invalid.roomA)).toEqual({ ok: false, code: "denied", reason: HUB_ROOM_HISTORY_OFF.en });
    expect(off.historyRpc).not.toHaveBeenCalled();
    expect(active.historyRpc).not.toHaveBeenCalled();
    expect(invalid.historyRpc).not.toHaveBeenCalled();
  });

  it("direct HubRoomPostAdapter.history() with neither requestScope nor historyScope still fails closed", async () => {
    const w = createRoomWorld();
    expect(await w.postAdapter.history({ agent: "agent-A", current: () => true }, w.roomA)).toEqual({ ok: false, code: "denied" });
    expect(w.historyRpc).not.toHaveBeenCalled();
  });

  it("restricted Classic rooms still refuse hub_room_history even when room_history is on and approvals are Off", async () => {
    expect(CLASSIC_RESTRICTED_TOOLS).not.toContain("hub_room_history");
    const hubRoomHistory = vi.fn();
    const ctx: any = {
      classicContactRestricted: () => true,
      fleetConfig: { defaults: {}, instances: { "classic-room": { tool_set: "full" } } },
      logger: { warn() {}, info() {}, debug() {}, error() {} },
      hubRoomHistory,
    };
    await expect(
      dispatchAgentOperation(ctx, "classic-room", "hub-room-history", { room: randomUUID() }),
    ).rejects.toThrow(ToolNotPermittedError);
    expect(hubRoomHistory).not.toHaveBeenCalled();
  });
});

describe("M-5890: hub_member.room_history Settings API, confirmation direction, and UI copy", () => {
  const path = "/api/settings/hub/room-history";
  const caps: SettingsExecution[] = [];
  afterEach(() => { for (const cap of caps.splice(0)) cap.close(); });

  async function callApi(o: { method?: string; replay?: boolean; admin?: boolean; gateway?: boolean; body?: unknown; initialRaw?: any } = {}) {
    const method = o.method ?? "PUT";
    const bytes = Buffer.from(JSON.stringify(o.body ?? { enabled: false }));
    const cap = new SettingsExecution({ current: () => true, snapshot: () => null });
    caps.push(cap);
    const req: any = o.replay
      ? createSettingsReplay({ method, url: path, body: bytes, binding: "owner", localAdmin: () => o.admin !== false }, cap)
      : Object.assign(new EventEmitter(), { method, url: path, headers: o.admin === false ? {} : { "x-agend-token": "test-token" } });
    if (o.gateway) bindGatewayRequest(req, { surface: "gateway", exposureId: "scratch", expectedOrigin: "https://scratch.invalid", isCurrent: () => true });
    const raw: any = o.initialRaw ?? { hub_member: { enabled: true, retained: "keep" } };
    const save = vi.fn((patches: any[]) => {
      raw.hub_member ??= {};
      for (const patch of patches) raw.hub_member[patch.path[1]] = patch.value;
    });
    const ctx: any = {
      webToken: "test-token", webSessions: null, fleetConfig: { defaults: {}, instances: {} }, configPath: "/scratch/fleet.yaml",
      getRawFleetConfig: () => raw, saveFleetConfig: save,
    };
    const result = await new Promise<{ status: number; body: any }>((resolve) => {
      let status = 0;
      const res: any = { writeHead(code: number) { status = code; }, end(text: string) { resolve({ status, body: JSON.parse(text) }); } };
      expect(handleSettingsRequest(req, res, new URL(path, "http://localhost"), ctx)).toBe(true);
      if (!o.replay) { req.emit("data", bytes); req.emit("end"); }
    });
    return { ...result, save, raw };
  }

  it("defaults to true when omitted, rejects non-boolean, and validates PUT input strictly", () => {
    expect(hubRoomHistorySettings({})).toEqual({ enabled: true });
    expect(hubRoomHistorySettings({ hub_member: { enabled: true } })).toEqual({ enabled: true });
    expect(hubRoomHistorySettings({ hub_member: { room_history: false } })).toEqual({ enabled: false });
    expect(() => hubRoomHistorySettings({ hub_member: { room_history: "false" } })).toThrow("invalid_hub_room_history");
    expect(parseHubRoomHistory({ enabled: false })).toEqual({ enabled: false });
    expect(() => parseHubRoomHistory({ enabled: true, extra: 1 })).toThrow("invalid_hub_room_history");
    expect(RAW_SETTINGS_FIELDS).toContain("hub_member.room_history");
  });

  it("GET defaults to true for admins and refuses non-admin / unconfirmed callers; PUT writes only hub_member.room_history", async () => {
    expect(await callApi({ method: "GET" })).toMatchObject({ status: 200, body: { ok: true, enabled: true } });
    expect(await callApi({ method: "GET", admin: false })).toMatchObject({ status: 403 });
    expect(await callApi({ method: "GET", gateway: true })).toMatchObject({ status: 403 });

    expect(await callApi({ replay: false })).toMatchObject({ status: 403 });
    expect(await callApi({ replay: true, admin: false })).toMatchObject({ status: 403 });
    expect(await callApi({ replay: true, body: { enabled: false, extra: true } })).toMatchObject({ status: 400 });

    const r = await callApi({ replay: true, body: { enabled: false } });
    expect(r).toMatchObject({ status: 200, body: { ok: true, enabled: false }, raw: { hub_member: { enabled: true, room_history: false, retained: "keep" } } });
    expect(r.save).toHaveBeenCalledExactlyOnceWith([{ path: ["hub_member", "room_history"], value: false }]);
  });

  it("turning off is immediate (narrowing: diff === null); turning back on requires confirmation (widening)", () => {
    expect(isSettingsMutation("PUT", path)).toBe(true);
    const ctxOff: any = { config: { defaults: {}, instances: {} }, classic: {}, hubRoomHistory: () => ({ enabled: true }) };
    const turnOff = prepareSettingsEffect("PUT", path, { enabled: false }, ctxOff);
    expect(turnOff.diff).toBeNull();

    const ctxOn: any = { config: { defaults: {}, instances: {} }, classic: {}, hubRoomHistory: () => ({ enabled: false }) };
    const turnOn = prepareSettingsEffect("PUT", path, { enabled: true }, ctxOn);
    expect(turnOn.diff).not.toBeNull();
    expect(turnOn.diff?.summary.join(" ")).toContain("Hub group rooms");
  });

  it("Settings → Hub UI switch copy and refusal text match copy PASS byte-for-byte with no tool names in UI", () => {
    const dict = uiDictionaries("src/ui/settings-hub-connection.js").strings;
    const str = (lang: "en" | "zh-TW", key: string) => dict.find((s) => s.lang === lang && s.key === key)?.text;
    expect(str("en", "roomHistoryLabel")).toBe("Let agents read Hub room history");
    expect(str("zh-TW", "roomHistoryLabel")).toBe("允許 Agent 讀取 Hub 房間歷史");
    expect(str("en", "roomHistoryHint")).toBe("Agents can read earlier text messages in the group rooms they belong to. When answering a question in a room, only that room.");
    expect(str("zh-TW", "roomHistoryHint")).toBe("Agent 可以讀取自己所在群組房間較早的文字訊息。回答房間裡的提問時，只能讀那個房間。");
    expect(str("en", "roomHistoryFailed")).toBe("Couldn't save. Try again.");
    expect(str("zh-TW", "roomHistoryFailed")).toBe("無法儲存，請再試一次。");
    expect(str("en", "roomHistoryHint")).not.toContain("hub_room_history");
    expect(str("zh-TW", "roomHistoryHint")).not.toContain("hub_room_history");
    expect(HUB_ROOM_HISTORY_OFF.en).toBe("Not available: room history is off on this Fleet. Its owner can turn it on in Settings → Hub.");
    expect(HUB_ROOM_HISTORY_OFF["zh-TW"]).toBe("無法使用：這個 Fleet 關閉了房間歷史。擁有者可以在「設定 → Hub」開啟。");
    expect(readFileSync("src/ui/settings-registry.js", "utf8")).toContain("hub_member.room_history");
  });

  it("Settings → Hub shows the room-history switch only when connected to a Hub, and shows its own save-failure line", async () => {
    const p = page({ url: "http://127.0.0.1:19291/settings/hub", storage: { agend_lang: "en" } });
    vi.stubGlobal("crypto", webcrypto);
    closed.push(() => { void p.unmount(); p.restore(); vi.unstubAllGlobals(); });
    const widget: any = await import("/ui/js/settings-hub-connection.js");
    const words: any = await import("/assets/app-i18n.js");
    const confirmations: any = await import("/ui/js/settings-confirm.js");
    const clientModule: any = await import("/ui/js/hub-client.js");
    closed.push(() => { confirmations.resetConfirmations(); clientModule.setHubClient(null); });
    words.setLang("en");

    const pairedState = {
      state: "paired",
      binding: "b".repeat(64),
      hub: {
        hubId: "11111111-2222-4333-8444-555555555555",
        name: "Example Hub",
        memberOrigin: "https://member.example.test",
        webOrigin: "https://hub.example.test",
        fingerprint: { kind: "hub-key", digest: "f".repeat(64) },
      },
      link: "online",
    };
    let pairing: any = { state: "unpaired" };
    let putFails = false;
    const fetched: string[] = [];
    clientModule.setHubClient({
      stub: false,
      pairing: async () => pairing,
      subscribe: () => () => {},
      exposures: async () => [],
      pairingNotices: () => [],
      connect: vi.fn(),
      disconnect: vi.fn(),
      cancel: vi.fn(),
    });
    vi.stubGlobal("fetch", vi.fn(async (url: string, init: any = {}) => {
      fetched.push(`${init.method ?? "GET"} ${url}`);
      if (url.startsWith("/api/settings/hub/membership")) {
        return { ok: true, status: 200, json: async () => ({ ok: true, enabled: pairing.state === "paired", connectionCardV1: true, pairing }) };
      }
      if (url === "/api/settings/hub/room-history") {
        if (init.method === "PUT" && putFails) return { ok: false, status: 500, json: async () => ({ error: "boom" }) };
        return { ok: true, status: 200, json: async () => ({ ok: true, enabled: true }) };
      }
      if (url === "/api/hub/member/company-join") return { ok: true, status: 200, json: async () => ({ ok: true, bound: pairing.state === "paired", operation: null, display: null }) };
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    }));

    // 1. Unpaired: switch is NOT rendered and endpoint is NOT fetched
    await p.mount(h(widget.HubConnectionSettings));
    await settle(25);
    expect(p.root.querySelector("#hubRoomHistory")).toBeNull();
    expect(fetched.some((u) => u.includes("/api/settings/hub/room-history"))).toBe(false);

    // 2. Paired: switch IS rendered; save failure shows its own message (not the connection card's)
    await p.unmount();
    pairing = pairedState;
    putFails = true;
    await p.mount(h(widget.HubConnectionSettings));
    await settle(25);
    const toggle = p.root.querySelector("#hubRoomHistory");
    expect(toggle).not.toBeNull();
    expect(toggle.checked).toBe(true);
    toggle.checked = false;
    fire(toggle, "change");
    await settle(25);
    const alert = p.root.querySelector(".hub-room-history-setting [role='alert']");
    expect(alert?.textContent).toBe("Couldn't save. Try again.");
    expect(p.root.textContent).not.toContain("The connection settings could not be verified.");
  });
});
