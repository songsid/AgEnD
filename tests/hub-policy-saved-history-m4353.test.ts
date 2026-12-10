// M-4353: pressing a level on the offer card saves the policy and the card says how many questions were waiting for it.
// The card is edited in place on Telegram/Discord; the same outcome is also kept in the agent's web chat as an AgEnD status
// row, since a web prompt shows it only until the card goes. Real FleetManager; adapters are inert doubles.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { FleetManager } from "../src/fleet-manager.js";
import { setLocale } from "../src/locale.js";
import { hubPolicyFallback } from "../src/hub/member/policy-offer.js";

const cleanup: Array<() => void> = [];
afterEach(() => { for (const close of cleanup.splice(0).reverse()) close(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });
const levels = [
  { title: "Progress and usage, no code", example: "Is the 2.4 page live? -> yes, these pages", withholds: "Source, keys" },
  { title: "Progress only", example: "How far is sharing? -> in progress, this week", withholds: "How, code, paths" },
];

function rig(waiting: number) {
  const dir = mkdtempSync(join(tmpdir(), "m4353-saved-"));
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
  const sse = vi.spyOn(fm, "emitSseEvent").mockImplementation(() => {});
  vi.spyOn(fm as any, "ensureDeliveryOutbox").mockImplementation(() => {});
  const hold = { agent: "agent", holdId: "hold", since: Date.now(), expiresAt: Date.now() + 86_400_000, exposureId: "exposure", consentId: "consent", count: 1 };
  const save = vi.fn(() => ({ waiting }));
  fm.attachHubMemberExposures({
    policyFallbackChoices: hubPolicyFallback,
    sharingPolicy: () => ({ exposureId: "exposure", consentId: "consent", policy: null, legacy: false }),
    sharingPolicyHold: () => hold, sharingPolicyHolds: () => [hold], saveSharingPolicy: save,
  } as any);
  const press = async (level: string) => {
    const nonce = [...(fm as any).pendingNonceButtons.keys()].find((k: string) => (fm as any).pendingNonceButtons.get(k)?.policySave);
    expect(nonce).toBeTruthy();
    return (fm as any).handleHubPolicyCallback({ callbackData: `hub-policy:${nonce}:${level}`, userId: "admin", username: "admin", messageId: "card", chatId,
      threadId, humanOrigin: { ingress: "action", platform: "telegram", adapter_id: adapterId, user_id: "admin", anchor_message_id: "card", event_id: "e1" }, ack: vi.fn() }, adapterId, adapter);
  };
  vi.spyOn(fm as any, "isHubPolicyAdmin").mockReturnValue(true);
  return { fm, adapter, sse, save, press, offer: () => fm.hubPolicyTool("agent", "offer", { levels, recommended: 2, message: "Someone on the Hub asked me something." }, () => true) };
}
const statusRows = (sse: ReturnType<typeof vi.fn>) => sse.mock.calls.filter(([e, d]: any[]) => e === "message" && d?.role === "status").map(([, d]: any[]) => d);

it.each([[1, "Sharing policy saved. 1 question was waiting for it."], [2, "Sharing policy saved. 2 questions were waiting for it."], [0, "Sharing policy saved."]])(
  "a press with %i waiting: the card is edited to the outcome, and the agent's web chat keeps it", async (n, text) => {
    const r = rig(n);
    await expect(r.offer()).resolves.toMatchObject({ status: "posted", messageId: "card" });
    expect(await r.press("level-2")).toBe(true);
    expect(r.save).toHaveBeenCalledTimes(1);
    expect(r.adapter.editMessageRemoveButtons).toHaveBeenCalledWith("group", "card", expect.stringContaining(text), expect.anything());
    expect(statusRows(r.sse)).toEqual([expect.objectContaining({ instance: "agent", sender: "AgEnD", role: "status", text })]);
  });

it("a save that fails keeps nothing in the chat: only the card says it could not be saved", async () => {
  const r = rig(1);
  r.save.mockImplementation(() => { throw Error("refused"); });
  await r.offer();
  expect(await r.press("level-2")).toBe(true);
  expect(statusRows(r.sse)).toEqual([]);
});

it("Prism P3: a Needs-you save with no card posted reports the same outcome: the response text and the web chat row", async () => {
  const r = rig(2);
  vi.spyOn(r.fm, "getInstanceStatus").mockReturnValue("crashed" as any);   // no offer card: Needs you offers the choice
  (r.fm as any).hubPolicyAttention.reconcile();
  const id = r.fm.hubPolicyHolds()[0]!.fallback!.id;
  expect((r.fm as any).hubPolicyCards.get("agent")).toBeUndefined();
  const host = { platform: "host" as const, adapterId: "host", userId: "operator", label: "Operator" };
  const text = "Sharing policy saved. 2 questions were waiting for it.";
  expect(await r.fm.saveHubPolicyChoice("agent", id, 2, () => host)).toEqual({ status: 200, code: "saved", text });
  expect(r.save).toHaveBeenCalledTimes(1);
  expect(r.adapter.editMessageRemoveButtons).not.toHaveBeenCalled();
  expect(statusRows(r.sse)).toEqual([expect.objectContaining({ instance: "agent", sender: "AgEnD", role: "status", text })]);
});
