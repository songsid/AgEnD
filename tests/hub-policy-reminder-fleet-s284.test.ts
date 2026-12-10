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
import { POLICY_REMINDER_MS, POLICY_REMINDER_RETRY_MS } from "../src/hub-sharing-policy-attention.js";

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
    saveSharingPolicy: vi.fn(() => ({ waiting: 0 })), // M-4353: the API answers how many questions were waiting
  } as any);
  const save = (fm as any).hubMemberExposureApi.saveSharingPolicy as ReturnType<typeof vi.fn>;
  const offer = () => fm.hubPolicyTool("agent", "offer", { levels, recommended: 2, message: "Someone on the Hub asked me something." }, () => true);
  return { fm, adapter, offer, save, end: () => { open = false; (fm as any).hubPolicyAttention.reconcile(); } };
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

it("its chat connection being down sends nothing elsewhere; the reminder goes once the connection is back (Prism #4752 3)", async () => {
  const r = rig();
  await r.offer();
  r.fm.adapters.delete("telegram-test");
  await vi.advanceTimersByTimeAsync(POLICY_REMINDER_MS + 1_000);
  expect(r.adapter.sendText).not.toHaveBeenCalled();
  expect((r.fm.emitSseEvent as any).mock.calls.filter((c: any[]) => c[0] === "message" && /Hub question/.test(c[1]?.text ?? ""))).toEqual([]);
  r.fm.adapters.set("telegram-test", r.adapter as any);
  await vi.advanceTimersByTimeAsync(POLICY_REMINDER_RETRY_MS);
  expect(r.adapter.sendText).toHaveBeenCalledTimes(1);
  expect(r.adapter.sendText).toHaveBeenCalledWith("group", expect.stringContaining("2 Hub questions"), { threadId: "topic", replyTo: "card" });
  await vi.advanceTimersByTimeAsync(POLICY_REMINDER_RETRY_MS * 3);
  expect(r.adapter.sendText).toHaveBeenCalledTimes(1);
});

it.each(["en", "zh-TW"] as const)("%s: Needs you carries each choice's full text, and a press saves exactly that text (Prism #4752 4)", (locale) => {
  const r = rig();
  setLocale(locale);
  vi.spyOn(r.fm, "getInstanceStatus").mockReturnValue("crashed" as any);
  (r.fm as any).hubPolicyAttention.reconcile();
  const item = r.fm.hubPolicyHolds()[0]!;
  const shown = hubPolicyFallback(locale);
  expect(item.fallback!.choices).toEqual(shown.map(c => ({ level: c.level, title: c.title, text: c.text })));
  const host = () => ({ platform: "host" as const, adapterId: "host", userId: "operator", label: "Operator" });
  r.fm.saveHubPolicyFallback("agent", item.fallback!.id, 2, host);
  expect(r.save).toHaveBeenCalledTimes(1);
  expect(r.save.mock.calls[0]![0].text).toBe(item.fallback!.choices.find(c => c.level === 2)!.text);
  setLocale("en");
});

it("a send whose answer was lost is not posted again: it may have landed (Prism #4752 re-review)", async () => {
  const r = rig();
  await r.offer();
  r.adapter.sendText.mockRejectedValueOnce(Error("socket hang up after the post was accepted"));
  await vi.advanceTimersByTimeAsync(POLICY_REMINDER_MS + 1_000);
  expect(r.adapter.sendText).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(POLICY_REMINDER_RETRY_MS * 4);
  expect(r.adapter.sendText).toHaveBeenCalledTimes(1);
});

it("the Needs-you save maps each refusal to its status; only an administrator's press saves (Fable #4752 A3)", async () => {
  const r = rig();
  vi.spyOn(r.fm, "getInstanceStatus").mockReturnValue("crashed" as any);
  (r.fm as any).hubPolicyAttention.reconcile();
  const id = r.fm.hubPolicyHolds()[0]!.fallback!.id;
  const host = { platform: "host" as const, adapterId: "host", userId: "operator", label: "Operator" };
  expect(await r.fm.saveHubPolicyChoice("agent", id, 2, () => null)).toEqual({ status: 403, code: "verification-required" });
  expect(await r.fm.saveHubPolicyChoice("agent", id, 2, () => ({ ...host, userId: "member" }))).toEqual({ status: 403, code: "forbidden" });
  expect(await r.fm.saveHubPolicyChoice("agent", "not-the-shown-choice", 2, () => host)).toEqual({ status: 409, code: "conflict" });
  expect(r.save).not.toHaveBeenCalled();
  expect(await r.fm.saveHubPolicyChoice("agent", id, 2, () => host)).toEqual({ status: 200, code: "saved", text: "Sharing policy saved." }); // M-4353: the saved outcome too
  expect(r.save).toHaveBeenCalledTimes(1);
});
