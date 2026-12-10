import { afterEach, describe, expect, it, vi } from "vitest";
import { FleetManager } from "../src/fleet-manager.js";
import { setLocale, t } from "../src/locale.js";
import { mayPress } from "../src/prompts/audience.js";
import { CLEAR_CONFIRM_CALLBACK_PREFIX, DASHBOARD_CALLBACK_PREFIX, promptCallbackPattern } from "../src/prompts/registry.js";
import { promptReason } from "../src/prompts/reasons.js";
import { promptTime } from "../src/prompts/settle.js";
import type { AdapterCallbackData, NonceButtonEntry } from "../src/prompts/spec.js";

const at = Date.parse("2026-12-10T10:00:00Z");
const nonce = "a".repeat(32);

function fixture() {
  setLocale("en");
  vi.useFakeTimers();
  vi.setSystemTime(at);
  const fm = Object.create(FleetManager.prototype) as any;
  fm.pendingNonceButtons = new Map();
  fm.webPromptClicks = new WeakSet();
  fm.logger = { warn: vi.fn(), debug: vi.fn(), info: vi.fn() };
  fm.isModelAdmin = (id: string) => id === "owner";
  fm.isFleetAdmin = (id: string) => id === "owner";
  const edit = vi.fn(async () => {});
  const sendText = vi.fn(async () => ({ chatId: "chat", messageId: "new" }));
  const adapter = { id: "fixture", editMessageRemoveButtons: edit, sendText } as unknown as NonceButtonEntry["adapter"];
  const entry: NonceButtonEntry = {
    nonce, prefix: CLEAR_CONFIRM_CALLBACK_PREFIX, instanceName: "worker", authChannelId: "topic",
    adapterId: "fixture", adapter, chatId: "chat", threadId: "topic", messageId: "message",
    expiredText: "old expired label", endContext: "Clear worker?", deadline: at + 1000,
  };
  fm.pendingNonceButtons.set(nonce, entry);
  const press = (userId: string, over: Partial<AdapterCallbackData> = {}, adapterId = adapter.id) => {
    const ack = vi.fn();
    const data = { callbackData: `${entry.prefix}${nonce}:cancel`, chatId: "chat", threadId: "topic", messageId: "message", userId, username: "Owner", ack, ...over };
    const result = fm.consumeNonceCallback(entry.prefix, promptCallbackPattern(entry.prefix as typeof CLEAR_CONFIRM_CALLBACK_PREFIX, /([0-9a-f]{32}):(cancel)$/), data, adapterId, adapter);
    return { ack, result };
  };
  return { fm, edit, sendText, entry, press };
}

afterEach(() => { vi.useRealTimers(); setLocale("en"); });

describe("shared prompt outcomes", () => {
  it("gives the model-admin refusal to a viewer and keeps the nonce for the administrator", async () => {
    const h = fixture();
    expect(h.press("viewer").ack).toHaveBeenCalledWith(promptReason("model-admin"));
    expect(h.fm.pendingNonceButtons.get(nonce)).toBe(h.entry);
    expect(h.press("owner", {}, "other").ack).toHaveBeenCalledWith(promptReason("unknown"));
    expect(h.press("owner", { threadId: "different" }).ack).toHaveBeenCalledWith(promptReason("wrong-place"));
    expect(h.press("owner").result).toEqual({ entry: h.entry, action: "cancel" });
    await h.fm.retireNonceButtons(h.entry, "message", "Cancelled.");
    expect(h.edit).toHaveBeenCalledExactlyOnceWith("chat", "message", `Clear worker?\nCancelled. ${t("prompt.outcome.answered", "Owner", promptTime(at))}`, "topic");
    expect(h.press("owner").ack).toHaveBeenCalledWith(promptReason("ended-answered", "Owner"));
    expect(h.press("viewer").ack).toHaveBeenCalledWith(promptReason("unknown"));
    expect(h.edit).toHaveBeenCalledOnce();
  });

  it("refuses an authorized press at the deadline even when the timer has not run", () => {
    const h = fixture();
    const deadline = h.entry.deadline!;
    // Model an overdue timer queued behind the click on the event loop.
    const timer = vi.fn();
    setTimeout(timer, 1000);
    vi.setSystemTime(deadline);
    expect(h.press("viewer").ack).toHaveBeenCalledWith(promptReason("model-admin"));
    expect(h.fm.pendingNonceButtons.get(nonce)).toBe(h.entry);
    expect(h.press("owner").ack).toHaveBeenCalledWith(promptReason("ended-expired", "Clear worker?", promptTime(deadline)));
    expect(h.fm.pendingNonceButtons.has(nonce)).toBe(false);
    expect(h.entry.decision).toBeUndefined();
    expect(h.edit).toHaveBeenCalledOnce();
    expect(timer).not.toHaveBeenCalled();
  });

  it("settles an unclaimed expiry with time and tells only a proven viewer the title", async () => {
    const h = fixture();
    h.entry.deadline = at;
    h.fm.pendingNonceButtons.delete(nonce);
    await h.fm.collapseNoncePrompt(h.entry);
    expect(h.edit).toHaveBeenCalledExactlyOnceWith("chat", "message", `Clear worker?\n${t("prompt.outcome.expired", promptTime(at))}`, "topic");
    expect(h.press("owner").ack).toHaveBeenCalledWith(promptReason("ended-expired", "Clear worker?", promptTime(at)));
    expect(h.press("viewer", { clickedText: "Private body" }).ack).toHaveBeenCalledWith(promptReason("unknown"));
  });

  it("keeps a private expiry body in place and never copies it into an edit-failure fallback", async () => {
    const h = fixture();
    Object.assign(h.entry, { prefix: DASHBOARD_CALLBACK_PREFIX, privateBody: true, requesterUserId: "owner", authChannelId: undefined, endContext: "Private fixture body" });
    expect(h.press("viewer").ack).toHaveBeenCalledWith(promptReason("unknown"));
    h.entry.deadline = at;
    h.fm.pendingNonceButtons.delete(nonce);
    await h.fm.collapseNoncePrompt(h.entry);
    expect(h.edit).toHaveBeenLastCalledWith("chat", "message", `Private fixture body\n${t("prompt.outcome.expired", promptTime(at))}`, "topic");
    expect(h.press("owner").ack).toHaveBeenCalledWith(promptReason("ended-expired", t("dashboard.public_close"), promptTime(at)));
    h.edit.mockRejectedValueOnce(Error("edit failed"));
    await h.fm.retireNonceButtons(h.entry, "message", "Closed.");
    expect(h.sendText).toHaveBeenCalledExactlyOnceWith("chat", "Closed.", { threadId: "topic" });
  });

  it("keeps a private interaction’s edit failure in that interaction", async () => {
    const h = fixture();
    const retire = vi.fn(async () => { throw Error("edit failed"); });
    const respondPrivate = vi.fn(async () => ({ chatId: "chat", messageId: "private" }));
    Object.assign(h.entry, { privateBody: true, retire, endContext: "Private fixture body" });
    await h.fm.retireNonceButtons(h.entry, "message", "Closed.", undefined, undefined, respondPrivate);
    expect(respondPrivate).toHaveBeenCalledExactlyOnceWith("Closed.");
    expect(h.sendText).not.toHaveBeenCalled();
  });

  it("allows a web viewer, including a guest, when the original reply is visible", () => {
    expect(mayPress({ rule: "web-viewer", visible: () => true }, undefined)).toBe(true);
    expect(mayPress({ rule: "web-viewer", visible: () => false }, "administrator")).toBe(false);
  });
});
