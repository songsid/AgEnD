import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { dispatchAgentOperation } from "../src/agent-endpoint.js";
import { FleetManager } from "../src/fleet-manager.js";

const cleanup: (() => void)[] = [];
afterEach(() => { for (const close of cleanup.splice(0)) close(); });

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "owner-note-"));
  const fm: any = new FleetManager(root);
  cleanup.push(() => { fm.stormWindow.shutdown(); rmSync(root, { recursive: true, force: true }); });
  fm.fleetConfig = { instances: { worker: { backend: "claude-code", agent_mode: "cli" } }, defaults: {} };
  const call = (op: string, args: Record<string, unknown>) => dispatchAgentOperation(fm, "worker", op, args);
  const rows = () => fm.webChatHistory.list("worker");
  fm.getDaemonBootId = () => "live";
  const cid = "hub-room-" + randomUUID();
  const signal = (type: string, correlationId = cid, extra = {}) =>
    fm.hubTurnSignal("worker", { type, correlationId, contactLimit: false, ...extra });
  const start = () => signal("hub_question_input");
  const end = () => signal("hub_question_turn_ended");
  const note = (text: string) => call("hub-owner-note", { text });
  return { fm, rows, call, cid, signal, start, end, note };
}

const marked = "Note after a Hub question\nsummary";
it("consumes only the matching end once", async () => {
  const { rows, call, cid, signal, start, end, note } = fixture();
  expect(await note("early")).toHaveProperty("error");
  start();
  expect(await note("old")).toEqual({ queued: true, replaced: false });
  expect(await note(" summary ")).toEqual({ queued: true, replaced: true });
  await expect(call("reply", { text: "early" })).rejects.toThrow(/hub_owner_note/);
  signal("hub_question_turn_ended", "hub-other");
  expect(rows()).toEqual([]);
  signal("hub_question_turn_ended", cid);
  end();
  await vi.waitFor(() => expect(rows().map((r: any) => r.text)).toEqual([marked]));
  expect(await note("late")).toHaveProperty("error");
});

it("rejects invalid text and extra fields without replacing the queued note", async () => {
  const { rows, start, end, call, note } = fixture();
  start();
  expect(await note("🌐".repeat(1000))).toEqual({ queued: true, replaced: false });
  for (const args of [{ text: " " }, { text: "🌐".repeat(1001) }, { text: 2 }, { text: "x", files: [] }, { text: "x", chat_id: "other" }])
    expect(await call("hub-owner-note", args)).toHaveProperty("error");
  end();
  await vi.waitFor(() => expect(rows()[0]?.text).toBe("Note after a Hub question\n" + "🌐".repeat(1000)));
});

it.each(["topic", "general", "failed"])("uses the configured %s route with no Hub context", async mode => {
  const { fm, rows, start, end, note } = fixture();
  const sendText = vi.fn(async () => {
    if (mode === "failed") throw Error("private summary");
    return { chatId: "group", messageId: "sent" };
  });
  const adapter = { id: "channel", type: "telegram", sendText };
  fm.getAdapterForInstance = () => adapter;
  fm.getGroupIdForInstance = () => "group";
  fm.isWebOnlyFleet = () => false;
  Object.assign(fm.fleetConfig.instances.worker, { topic_id: "thread", general_topic: mode === "general" });
  const events: any[] = [];
  fm.emitSseEvent = (kind: string, data: any) => { if (kind === "message") events.push(data); };
  start();
  expect(await note("summary")).toEqual({ queued: true, replaced: false });
  expect(sendText).not.toHaveBeenCalled();
  end(); end();
  await vi.waitFor(() => expect(events).toHaveLength(1));
  expect(sendText).toHaveBeenCalledTimes(1);
  const [chat, text, opts] = sendText.mock.calls[0] as unknown as [string, string, {threadId?: string}];
  expect([chat, text, opts?.threadId]).toEqual(["group", marked, mode === "general" ? undefined : "thread"]);
  if (mode === "failed") {
    expect(events[0].text).toBe("Couldn’t deliver the owner note after the Hub question.");
    expect(rows()).toEqual([]);
  } else expect(events[0].text).toBe(marked);
});

it.each(["boot", "permission", "removed", "turn"])("does not deliver after a change of %s", async cause => {
  const { fm, rows, signal, start, end, note } = fixture();
  start();
  expect(await note("summary")).toHaveProperty("queued", true);
  if (cause === "boot") fm.getDaemonBootId = () => "new";
  if (cause === "permission") fm.checkToolPermission = (_: string, name: string, tool: string) => ({ allowed: tool !== "reply" });
  if (cause === "removed") delete fm.fleetConfig.instances.worker;
  if (cause === "turn") signal("hub_question_input", "hub-next");
  end();
  signal("hub_question_turn_ended", "hub-next");
  await new Promise(resolve => setImmediate(resolve));
  if (cause === "boot" || cause === "permission") {
    expect(rows()).toEqual([expect.objectContaining({ role: "status", text: "Couldn’t deliver the owner note after the Hub question." })]);
  } else expect(rows()).toEqual([]);
});

it("queues a saved-policy 1:1 exposure note and sends only the note after the matching turn", async () => {
  const { fm, signal, note, rows, call } = fixture();
  const cid = "hub-" + randomUUID();
  const sharingConsent = { exposureId: "exposure", consentId: "consent" };
  fm.hubMemberExposureApi = { sharingPolicy: () => ({ ...sharingConsent, legacy: false,
    policy: { level: 2, version: 1, text: "Share release dates." } }) };
  fm.deliverToInstance = vi.fn(async () => true);
  await fm.deliverHubQuestion({ agent: "worker", correlationId: cid, sharingConsent, text: "Private question",
    stillCurrent: () => true, beforeInput: async () => true });
  const { meta } = fm.deliverToInstance.mock.calls[0][1];
  expect(meta).toMatchObject({ correlation_id: cid, hub_sharing_policy: "answer-only" });
  signal("hub_question_input", cid, { answerOnly: true, contactLimit: true });
  await expect(call("reply", { text: "early" })).rejects.toThrow(/hub_owner_note/);
  expect(await note("old")).toEqual({ queued: true, replaced: false });
  signal("hub_question_turn_state", cid, { answerOnly: true, contactLimit: true });
  expect(await note("summary")).toEqual({ queued: true, replaced: true });
  signal("hub_question_turn_ended", "hub-" + randomUUID());
  expect(rows()).toEqual([]);
  signal("hub_question_turn_ended", cid);
  await vi.waitFor(() => expect(rows().map((r: any) => r.text)).toEqual([marked]));
  expect(await note("late")).toHaveProperty("error");
});

it("requires the live daemon and correlation on IPC for a saved-policy room note", async () => {
  const { fm, signal, cid, end, rows } = fixture();
  signal("hub_question_input", cid, { answerOnly: true });
  expect(rows()).toEqual([]);
  const send = vi.fn(() => true);
  fm.instanceIpcClients.set("worker", { send });
  fm.touchActivity = fm.setTopicIcon = vi.fn();
  for (const [boot, correlation] of [["old", cid], ["live", "hub-old"], ["live", cid]]) {
    await fm.handleOutboundFromInstance("worker", { tool: "hub_owner_note", args: { text: "summary" },
      sourceDaemonBootId: boot, hubCorrelation: correlation, requestId: 1 });
    expect(send).toHaveBeenLastCalledWith(expect.objectContaining(boot === "live" && correlation === cid
      ? { result: { queued: true, replaced: false } } : { error: expect.any(String) }));
  }
  end();
  await vi.waitFor(() => expect(rows()[0]?.text).toBe(marked));
});

it("rechecks the Hub floor if another input arrives while resolving the final route", async () => {
  const { fm, rows, start, end, note, signal } = fixture();
  start();
  expect(await note("private")).toHaveProperty("queued", true);
  const route = fm.ownerNoteRoute.bind(fm);
  fm.ownerNoteRoute = (agent: string) => {
    const target = route(agent);
    signal("hub_question_input", "hub-new");
    return target;
  };
  end();
  await new Promise(resolve => setImmediate(resolve));
  expect(rows()).toEqual([expect.objectContaining({ role: "status", text: "Couldn’t deliver the owner note after the Hub question." })]);
});

it("does not consume another correlation or replay a consumed slot after reconnect", async () => {
  const { fm, rows, start, end, note, signal, cid } = fixture();
  start();
  await note("summary");
  signal("hub_question_turn_ended", "hub-other");
  await new Promise(resolve => setImmediate(resolve));
  expect(rows()).toEqual([]);
  expect(fm.ownerNoteTurn("worker")).toBe(cid);
  end();
  signal("hub_question_turn_state", cid);
  end();
  await new Promise(resolve => setImmediate(resolve));
  expect(rows().map((r: any) => r.text)).toEqual([marked]);
});

it("rejects a stale slot even if the daemon's confirmed turn differs from the slot", async () => {
  const { fm, rows, start, note, cid } = fixture();
  start();
  await note("private");
  // A split view of the two guards must fail closed, even if cleanup of the old slot was missed.
  fm.hubAnswerTurns.set("worker", null);
  expect(await note("late")).toHaveProperty("error");
  fm.hubAnswerTurns.set("worker", "hub-another");
  fm.hubQuestionTurnEnded("worker", "hub-another");
  await new Promise(resolve => setImmediate(resolve));
  expect(rows()).toEqual([]);
  expect(fm.ownerNoteTurn("worker")).not.toBe(cid);
});

it("never accepts a new daemon into an earlier boot's question", async () => {
  const { fm, start, note } = fixture();
  start();
  fm.getDaemonBootId = () => "next";
  expect(await note("private")).toHaveProperty("error");
});

it("a turn of unknown status closes the slot even if its correlation was supplied", async () => {
  const { rows, start, end, note, signal, cid } = fixture();
  start();
  await note("old");
  signal("hub_question_turn_state", cid, { unknown: true });
  expect(await note("private")).toHaveProperty("error");
  end();
  await new Promise(resolve => setImmediate(resolve));
  expect(rows()).toEqual([]);
});

it("refuses a subagent and a revoked HTTP caller with an otherwise valid source", async () => {
  const { fm, start, end, rows, cid } = fixture();
  start();
  const send = vi.fn(() => true);
  fm.instanceIpcClients.set("worker", { send });
  fm.touchActivity = fm.setTopicIcon = vi.fn();
  await fm.handleOutboundFromInstance("worker", { tool: "hub_owner_note", args: { text: "private" },
    sourceDaemonBootId: "live", hubCorrelation: cid, requestId: 1, senderSessionName: "subagent" });
  expect(send).toHaveBeenCalledWith(expect.objectContaining({ error: expect.any(String) }));
  expect(await dispatchAgentOperation(fm, "worker", "hub-owner-note", { text: "private" }, undefined, () => false)).toHaveProperty("error");
  end();
  await new Promise(resolve => setImmediate(resolve));
  expect(rows()).toEqual([]);
});

it("a Classic room cannot use a configured topic as an owner route", async () => {
  const { fm, start, note } = fixture();
  fm.fleetConfig.instances.worker.topic_id = "thread";
  fm.isWebOnlyFleet = () => false;
  fm.getGroupIdForInstance = () => "group";
  fm.getAdapterForInstance = () => ({ type: "telegram", id: "chat" });
  fm.classicChannels = { getAll: () => [{ instanceName: "worker" }] };
  start();
  expect(await note("private")).toHaveProperty("error");
});
