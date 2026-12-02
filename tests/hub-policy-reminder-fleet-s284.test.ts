// M-4097 P3 (S-284) with P2 (S-283): the offer P2 posts is timed by P3 at once — 30 minutes later one reminder goes
// under the posted buttons, in the same chat. A press before then (the hold ends) means no reminder.
// Real FleetManager; every adapter is an inert double. Never a live Fleet start.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { FleetManager } from "../src/fleet-manager.js";
import { setLocale } from "../src/locale.js";
import { hubPolicyFallback } from "../src/hub/member/policy-offer.js";
import { POLICY_REMINDER_MS } from "../src/hub/member/sharing-policy-attention.js";

const cleanup: Array<() => void> = [];
afterEach(() => { for (const close of cleanup.splice(0).reverse()) close(); vi.useRealTimers(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });

const levels = [
  { title: "Progress and usage, no code", example: "Is the 2.4 page live? -> yes, these pages", withholds: "Source, keys" },
  { title: "Progress only", example: "How far is sharing? -> in progress, this week", withholds: "How, code, paths" },
];

function rig() {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  const dir = mkdtempSync(join(tmpdir(), "s284-remind-"));
  vi.stubEnv("AGEND_HOME", dir);
  setLocale("en");
  const fm = new FleetManager(dir);
  cleanup.push(() => { (fm as any).hubPolicyAttention?.stop(); fm.spawnGate.shutdown(); fm.stormWindow.shutdown(); rmSync(dir, { recursive: true, force: true }); });
  const adapterId = "telegram-test", chatId = "group", threadId = "topic";
  const channel = { id: adapterId, type: "telegram", mode: "topic", group_id: chatId, access: { mode: "open", allowed_users: ["admin"] } };
  const adapter = { type: "telegram", id: adapterId, notifyAlert: vi.fn().mockResolvedValue({ chatId, threadId, messageId: "card" }),
    editMessageRemoveButtons: vi.fn().mockResolvedValue(undefined), sendText: vi.fn().mockResolvedValue({ messageId: "r1" }), getBotUserId: () => "bot" };
  fm.fleetConfig = { defaults: {}, channels: [channel], instances: { agent: { topic_id: threadId, working_directory: dir } } } as any;
  fm.adapter = adapter as any;
  fm.worlds.set(adapterId, { adapter, groupId: chatId, id: adapterId, channelConfig: channel, accessManager: { isAllowed: () => true } } as any);
  fm.adapters.set(adapterId, adapter as any);
  vi.spyOn(fm, "emitSseEvent").mockImplementation(() => {});
  vi.spyOn(fm as any, "ensureDeliveryOutbox").mockImplementation(() => {});
  let open = true;
  const hold = () => ({ agent: "agent", holdId: "hold", since: Date.now(), expiresAt: Date.now() + 86_400_000, exposureId: "exposure", consentId: "consent", count: 2 });
  const first = hold();
  fm.attachHubMemberExposures({
    policyFallbackChoices: hubPolicyFallback,
    sharingPolicy: () => ({ exposureId: "exposure", consentId: "consent", policy: null, legacy: false }),
    sharingPolicyHold: () => open ? first : null,
    sharingPolicyHolds: () => open ? [first] : [],
    saveSharingPolicy: vi.fn(),
  } as any);
  const offer = () => fm.hubPolicyTool("agent", "offer", { levels, recommended: 2, message: "Someone on the Hub asked me something." }, () => true);
  return { fm, adapter, offer, end: () => { open = false; (fm as any).hubPolicyAttention.reconcile(); } };
}

it("the offer P2 posts gets one reminder 30 minutes later, under its buttons in the same chat", async () => {
  const r = rig();
  await expect(r.offer()).resolves.toMatchObject({ status: "posted", messageId: "card" });
  await vi.advanceTimersByTimeAsync(POLICY_REMINDER_MS - 1_000);
  expect(r.adapter.sendText).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(2_000);
  expect(r.adapter.sendText).toHaveBeenCalledTimes(1);
  expect(r.adapter.sendText).toHaveBeenCalledWith("group", expect.stringContaining("2 Hub question"), { threadId: "topic", replyTo: "card" });
  await vi.advanceTimersByTimeAsync(POLICY_REMINDER_MS * 2);
  expect(r.adapter.sendText).toHaveBeenCalledTimes(1);
});

it("a hold that ends before the 30 minutes sends no reminder", async () => {
  const r = rig();
  await r.offer();
  await vi.advanceTimersByTimeAsync(10 * 60_000);
  r.end();
  await vi.advanceTimersByTimeAsync(POLICY_REMINDER_MS);
  expect(r.adapter.sendText).not.toHaveBeenCalled();
});
