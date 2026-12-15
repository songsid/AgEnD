import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { dispatchAgentOperation } from "../src/agent-endpoint.js";
import { FleetManager } from "../src/fleet-manager.js";

const cleanup: (() => void)[] = [];
afterEach(() => { for (const close of cleanup.splice(0)) close(); });

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "agent-web-reply-"));
  const fm: any = new FleetManager(root);
  cleanup.push(() => { fm.stormWindow.shutdown(); rmSync(root, { recursive: true, force: true }); });
  fm.fleetConfig = { instances: { worker: { backend: "claude-code", agent_mode: "cli" } }, defaults: {} };
  const call = (op: string, args: Record<string, unknown>) => dispatchAgentOperation(fm, "worker", op, args);
  const rows = () => fm.webChatHistory.list("worker");
  return { fm, root, call, rows };
}

it("a Hub report stays private and only a separate CLI reply after the turn reaches the dashboard", async () => {
  const { fm, call, rows } = fixture();
  const correlationId = "hub-room-" + randomUUID();
  fm.getDaemonBootId = () => "fixture";
  fm.hubReports = vi.fn(async () => ({ ok: true, message: "Received" }));
  fm.hubTurnSignal("worker", { type: "hub_question_input", correlationId, contactLimit: false });
  expect(await call("report", { target_instance: "agend-hub", summary: "Room answer", correlation_id: correlationId }))
    .toMatchObject({ sent: true });
  expect(fm.hubReports).toHaveBeenCalledOnce();
  await expect(call("reply", { text: "Owner update" })).rejects.toThrow(/Hub/);
  fm.hubTurnSignal("worker", { type: "hub_question_turn_ended", correlationId });
  expect(rows()).toHaveLength(0);
  // Retries coalesce only while the original send is still in flight.
  const [first, retry] = await Promise.all([call("reply", { text: "Owner update" }), call("reply", { text: "Owner update" })]);
  expect(first).toMatchObject({ chatId: "web", messageId: expect.any(String) });
  expect(retry).toEqual(first);
  expect(rows()).toHaveLength(1);
  expect(rows()[0]).toMatchObject({ text: "Owner update", role: "agent" });
});

it("web-only CLI replies ignore stale channel destinations and keep previews on a single row", async () => {
  const { fm, root, call, rows } = fixture();
  const dir = join(root, "instances", "worker");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "last-chat.json"), JSON.stringify({ chatId: "old", adapterId: "old" }));
  const sendText = vi.fn();
  fm.adapters.set("old", { sendText });
  const capture = vi.spyOn(fm, "captureReplyPreview");
  const previews = [{ path: "src/app.ts", line: 2 }];
  expect(await call("reply", { text: "Change", previews })).toMatchObject({ chatId: "web" });
  expect(sendText).not.toHaveBeenCalled();
  expect(capture).not.toHaveBeenCalled();
  expect(rows()).toHaveLength(1);
  expect(rows()[0]).toMatchObject({ text: "Change", previews });
});

it("only an explicit reply from a registered web-only agent gets the dashboard destination", async () => {
  const { fm, call, rows } = fixture();
  expect(fm.captureWebOnlyReply("missing")).toBeUndefined();
  for (const op of ["edit", "react"]) expect(await call(op, { message_id: "other" })).toHaveProperty("error");
  fm.isClassicInstance = () => true;
  expect(fm.captureWebOnlyReply("worker")).toBeUndefined();
  fm.isClassicInstance = () => false;
  fm.worlds.set("chat", { groupId: "group" });
  expect(fm.captureWebOnlyReply("worker")).toBeUndefined();
  fm.worlds.clear();
  fm.fleetConfig.channels = [{ type: "discord", id: "configured" }];
  expect(fm.captureWebOnlyReply("worker")).toBeUndefined();
  expect(rows()).toHaveLength(0);
});

it("an explicit restricted room route takes precedence over the web-only dashboard", async () => {
  const { fm, call, rows } = fixture();
  const room = { adapterId: "chat", chatId: "room", threadId: "thread" };
  const sent = { chatId: room.chatId, messageId: "sent" };
  const sendText = vi.fn(async () => sent);
  fm.adapters.set(room.adapterId, { id: room.adapterId, type: "telegram", sendText });
  // Isolate the endpoint guard from the separate Classic roster check.
  expect(fm.captureWebOnlyReply("worker")).toBeDefined();
  fm.restrictedClassicRouting = () => room;
  expect(await call("reply", { text: "Room update" })).toEqual(sent);
  expect(sendText).toHaveBeenCalledExactlyOnceWith("room", "Room update", expect.objectContaining({ threadId: "thread" }));
  expect(rows()).toHaveLength(0);
});
