/**
 * M-5890: Hub room history on by default (`hub_member.room_history`, default true),
 * decoupled from Request-based contact approvals while keeping originating-room binding,
 * 1:1 refusal, unknown/lapsed/restricted fail-closed rules, mid-call rechecks,
 * restricted Classic room exclusions, and Settings → Hub API & copy.
 */
import Database from "better-sqlite3";
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FleetManager, HUB_ROOM_HISTORY_OFF } from "../src/fleet-manager.js";
import { CLASSIC_RESTRICTED_TOOLS } from "../src/contact-auth-types.js";
import { dispatchAgentOperation, ToolNotPermittedError } from "../src/agent-endpoint.js";
import { setLocale } from "../src/locale.js";
import { HubRoomAskAdapter, HUB_ROOM_ASK_MIGRATION } from "../src/hub/member/room-ask.js";
import { HubRoomPostAdapter } from "../src/hub/member/room-post.js";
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

  const key = Buffer.alloc(32, 9);
  const exposureId = randomUUID(), consentId = randomUUID();
  let token = "owned-token-1";
  const localExposure = (id: string) =>
    id === exposureId ? { agent: "agent-A", consentId, revision: 1, token } : null;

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
  });
  closed.push(() => postAdapter.close());

  const historyRpc = vi.fn(async (_exp: string, room: string) => ({
    ok: true as const,
    roomId: room === "Room A" ? roomA : room,
    note: ROOM_HISTORY_NOTE as typeof ROOM_HISTORY_NOTE,
    messages: [],
  }));
  postAdapter.connected({
    features: new Set(["welcome-caps-v1", "room-ask-v1", "room-post-v1", "room-history-v1"]),
    current: () => true,
    list: async () => ({ ok: true, exposureId, rooms: [] }),
    post: async () => ({ ok: false, code: "unavailable" }),
    history: historyRpc,
  });

  const admitRoomAsk = (roomId: string, roomName = "Room A"): string => {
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
    return row.cid;
  };

  const hubAnswerTurns = new Map<string, string | null>();
  let restricted = false;
  let restrictedThrows = false;
  let rawFleetConfig: unknown = opts.roomHistory === undefined ? {} : { hub_member: { room_history: opts.roomHistory } };

  const fm: any = {
    rawFleetConfig,
    hubAgentRooms: postAdapter,
    hubAnswerTurns,
    ownerNoteTurns: new Map(),
    getDaemonBootId: () => "boot-1",
    hubContactRestricted: (_agent: string) => {
      if (restrictedThrows) throw new Error("unreadable");
      return restricted;
    },
    hubRoomTurnOrigin: (cid: string, agent: string) => askAdapter.roomOfTurn(cid, agent),
    hubRoomHistory: FleetManager.prototype.hubRoomHistory,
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
      roomA, roomB, db, fm, askAdapter, postAdapter, historyRpc, hubAnswerTurns, admitRoomAsk,
      setRoomHistory: (v: unknown) => { fm.rawFleetConfig = { hub_member: { room_history: v } }; },
      setRestricted: (v: boolean) => { restricted = v; },
      setRestrictedThrows: (v: boolean) => { restrictedThrows = v; },
      lapseShare: () => { token = "rotated-token"; },
      call: (room: string) => proxy.hubRoomHistory!({ agent: "agent-A", current: () => true }, room),
    };
  }

  return {
    roomA, roomB, db, fm, askAdapter, postAdapter, historyRpc, hubAnswerTurns, admitRoomAsk,
    setRoomHistory: (v: unknown) => { fm.rawFleetConfig = { hub_member: { room_history: v } }; },
    setRestricted: (v: boolean) => { restricted = v; },
    setRestrictedThrows: (v: boolean) => { restrictedThrows = v; },
    lapseShare: () => { token = "rotated-token"; },
    call: (room: string, agent = "agent-A") => fm.hubRoomHistory({ agent, current: () => true }, room),
  };
}

describe("M-5890: Off-mode decoupled hub_room_history security matrix", () => {
  it("owner turn (turn === null, not restricted) reads any member group room by ID or name with approvals Off", async () => {
    const w = createRoomWorld();
    w.hubAnswerTurns.set("agent-A", null);
    expect(await w.call(w.roomA)).toMatchObject({ ok: true, roomId: w.roomA });
    expect(await w.call(w.roomB)).toMatchObject({ ok: true, roomId: w.roomB });
    expect(await w.call("Room A")).toMatchObject({ ok: true, roomId: w.roomA });
    expect(w.historyRpc).toHaveBeenCalledTimes(3);
  });

  it("Hub room turn for room A reads room A by exact UUID only; room B and room name are refused with room A UUID hint", async () => {
    const w = createRoomWorld();
    const cidA = w.admitRoomAsk(w.roomA, "Room A");
    w.hubAnswerTurns.set("agent-A", cidA);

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
    w.hubAnswerTurns.set("agent-A", `hub-${randomUUID()}`);
    expect(await w.call(w.roomA)).toEqual({ ok: false, code: "denied", reason: REQUEST_CONTEXT_POLICY_COPY.en.room });
    expect(w.historyRpc).not.toHaveBeenCalled();
  });

  it("unknown turn state (never reported or unknown:true after reconnect) fails closed", async () => {
    const w = createRoomWorld();
    // Never reported
    expect(await w.call(w.roomA)).toEqual({ ok: false, code: "denied", reason: REQUEST_CONTEXT_POLICY_COPY.en.uncovered });

    // Confirmed owner turn works first
    w.fm.hubTurnSignal("agent-A", { type: "hub_question_turn_state", correlationId: null });
    expect(await w.call(w.roomA)).toMatchObject({ ok: true, roomId: w.roomA });

    // After daemon reconnect with unreadable hub-answer-turn.json (`unknown: true`), old `null` is cleared -> fail closed!
    w.fm.hubTurnSignal("agent-A", { type: "hub_question_turn_state", correlationId: null, unknown: true });
    expect(w.hubAnswerTurns.has("agent-A")).toBe(false);
    expect(await w.call(w.roomA)).toEqual({ ok: false, code: "denied", reason: REQUEST_CONTEXT_POLICY_COPY.en.uncovered });
    expect(w.historyRpc).toHaveBeenCalledTimes(1);
  });

  it("fails closed on missing, tampered/unreadable, wrong-agent, wrong-Hub, or lapsed hub_room_asks rows", async () => {
    // Missing row
    const w1 = createRoomWorld();
    w1.hubAnswerTurns.set("agent-A", `hub-room-${randomUUID()}`);
    expect(await w1.call(w1.roomA)).toEqual({ ok: false, code: "denied", reason: REQUEST_CONTEXT_POLICY_COPY.en.room });

    // Tampered/unreadable ciphertext
    const w2 = createRoomWorld();
    const cid2 = w2.admitRoomAsk(w2.roomA);
    w2.db.prepare("UPDATE hub_room_asks SET value=? WHERE cid=?").run("corrupt-base64", cid2);
    w2.hubAnswerTurns.set("agent-A", cid2);
    expect(await w2.call(w2.roomA)).toEqual({ ok: false, code: "denied", reason: REQUEST_CONTEXT_POLICY_COPY.en.room });

    // Wrong agent
    const w3 = createRoomWorld();
    const cid3 = w3.admitRoomAsk(w3.roomA);
    w3.hubAnswerTurns.set("agent-B", cid3);
    expect(await w3.call(w3.roomA, "agent-B")).toEqual({ ok: false, code: "denied", reason: REQUEST_CONTEXT_POLICY_COPY.en.room });

    // Lapsed share (token changed)
    const w4 = createRoomWorld();
    const cid4 = w4.admitRoomAsk(w4.roomA);
    w4.hubAnswerTurns.set("agent-A", cid4);
    w4.lapseShare();
    expect(await w4.call(w4.roomA)).toEqual({ ok: false, code: "denied", reason: REQUEST_CONTEXT_POLICY_COPY.en.room });

    // Wrong Hub (ask from hub-1, room adapter on hub-2)
    const w5 = createRoomWorld({ hubId: "hub-2", askHubId: "hub-1" });
    const cid5 = w5.admitRoomAsk(w5.roomA);
    w5.hubAnswerTurns.set("agent-A", cid5);
    expect(await w5.call(w5.roomA)).toEqual({ ok: false, code: "denied" });
    expect(w5.historyRpc).not.toHaveBeenCalled();
  });

  it("fails closed when a Hub contact window is restricted or unreadable even if turn === null", async () => {
    const w = createRoomWorld();
    w.hubAnswerTurns.set("agent-A", null);
    w.setRestricted(true);
    expect(await w.call(w.roomA)).toEqual({ ok: false, code: "denied", reason: REQUEST_CONTEXT_POLICY_COPY.en.room });

    w.setRestricted(false);
    w.setRestrictedThrows(true);
    expect(await w.call(w.roomA)).toEqual({ ok: false, code: "denied", reason: REQUEST_CONTEXT_POLICY_COPY.en.room });
    expect(w.historyRpc).not.toHaveBeenCalled();
  });

  it("mid-call recheck discards results as stale when switch turns off, turn changes/starts, or share lapses", async () => {
    // 1. Switch turned off mid-read (owner turn)
    const w1 = createRoomWorld();
    w1.hubAnswerTurns.set("agent-A", null);
    let finish1!: (v: any) => void;
    w1.historyRpc.mockImplementation(() => new Promise((r) => { finish1 = r; }));
    const p1 = w1.call(w1.roomA);
    w1.setRoomHistory(false);
    finish1({ ok: true, roomId: w1.roomA, note: ROOM_HISTORY_NOTE, messages: [] });
    expect(await p1).toEqual({ ok: false, code: "stale" });

    // 2. Owner turn enters a Hub turn mid-read
    const w2 = createRoomWorld();
    w2.hubAnswerTurns.set("agent-A", null);
    let finish2!: (v: any) => void;
    w2.historyRpc.mockImplementation(() => new Promise((r) => { finish2 = r; }));
    const p2 = w2.call(w2.roomA);
    w2.hubAnswerTurns.set("agent-A", `hub-${randomUUID()}`);
    finish2({ ok: true, roomId: w2.roomA, note: ROOM_HISTORY_NOTE, messages: [] });
    expect(await p2).toEqual({ ok: false, code: "stale" });

    // 3. Hub room turn ends mid-read
    const w3 = createRoomWorld();
    const cid3 = w3.admitRoomAsk(w3.roomA);
    w3.hubAnswerTurns.set("agent-A", cid3);
    let finish3!: (v: any) => void;
    w3.historyRpc.mockImplementation(() => new Promise((r) => { finish3 = r; }));
    const p3 = w3.call(w3.roomA);
    w3.hubAnswerTurns.set("agent-A", null);
    finish3({ ok: true, roomId: w3.roomA, note: ROOM_HISTORY_NOTE, messages: [] });
    expect(await p3).toEqual({ ok: false, code: "stale" });

    // 4. Share lapses mid-read during a Hub room turn
    const w4 = createRoomWorld();
    const cid4 = w4.admitRoomAsk(w4.roomA);
    w4.hubAnswerTurns.set("agent-A", cid4);
    let finish4!: (v: any) => void;
    w4.historyRpc.mockImplementation(() => new Promise((r) => { finish4 = r; }));
    const p4 = w4.call(w4.roomA);
    w4.lapseShare();
    finish4({ ok: true, roomId: w4.roomA, note: ROOM_HISTORY_NOTE, messages: [] });
    expect(await p4).toEqual({ ok: false, code: "stale" });
  });

  it("hub_member.room_history: false refuses in both Off and Active modes (EN and zh-TW), and invalid config fails closed", async () => {
    const off = createRoomWorld({ roomHistory: false });
    off.hubAnswerTurns.set("agent-A", null);
    expect(await off.call(off.roomA)).toEqual({ ok: false, code: "denied", reason: HUB_ROOM_HISTORY_OFF.en });

    setLocale("zh-TW");
    expect(await off.call(off.roomA)).toEqual({ ok: false, code: "denied", reason: HUB_ROOM_HISTORY_OFF["zh-TW"] });
    setLocale("en");

    const active = createRoomWorld({ policyMode: "active", roomHistory: false });
    expect(await active.call(active.roomA)).toEqual({ ok: false, code: "denied", reason: HUB_ROOM_HISTORY_OFF.en });

    const invalid = createRoomWorld({ roomHistory: "yes" });
    invalid.hubAnswerTurns.set("agent-A", null);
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
    expect(str("zh-TW", "roomHistoryHint")).toBe("Agent 可以讀取自己所在群組房間較早的文字訊息；回答房間裡的提問時，只能讀那個房間。");
    expect(str("en", "roomHistoryHint")).not.toContain("hub_room_history");
    expect(str("zh-TW", "roomHistoryHint")).not.toContain("hub_room_history");
    expect(HUB_ROOM_HISTORY_OFF.en).toBe("Not available: room history is off on this Fleet. Its owner can turn it on in Settings → Hub.");
    expect(HUB_ROOM_HISTORY_OFF["zh-TW"]).toBe("無法使用：這個 Fleet 關閉了房間歷史。擁有者可以在「設定 → Hub」開啟。");
    expect(readFileSync("src/ui/settings-registry.js", "utf8")).toContain("hub_member.room_history");
  });
});
