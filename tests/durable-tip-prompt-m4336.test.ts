import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import type { AlertData } from "../src/channel/types.js";
import { FleetManager } from "../src/fleet-manager.js";
import { SchedulerDb } from "../src/scheduler/db.js";

const place = { chatId: "-100", threadId: "42", messageId: "81" };

function rig(topic = place.threadId) {
  const dir = mkdtempSync(join(tmpdir(), "agend-durable-tip-"));
  const db = new SchedulerDb(join(dir, "scheduler.db"));
  let posted = 0;
  const adapter = {
    id: "tg", type: "telegram",
    notifyAlert: vi.fn(async (_chat: string, _notice: AlertData, opts?: { threadId?: string }) => ({
      chatId: place.chatId, threadId: opts?.threadId, messageId: String(81 + posted++),
    })),
    editMessageRemoveButtons: vi.fn(async () => {}),
    removeMessageButtons: vi.fn(async () => {}),
  };
  let current: any;
  const boot = async () => {
    current = new FleetManager(dir) as any;
    current.scheduler = { db };
    current.settingsGeneralRoute = () => ({
      adapterId: adapter.id, adapter, chatId: place.chatId, topic, current: () => true,
    });
    current.isFleetAdmin = (id: string) => id === "42";
    current.openDurablePromptStore();
    await current.restoreDurablePrompts();
    return current;
  };
  const close = async () => {
    if (!current) return;
    await current.retirePendingNoncePrompts();
    clearInterval(current.durablePromptSweep);
    current.durablePromptStore.close();
    current = undefined;
  };
  const dispose = async () => {
    await close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  };
  return { adapter, db, boot, close, dispose };
}

it("re-arms the bound advanced-tip card and passes its recorded claim key to the live owner", async () => {
  const r = rig();
  try {
    const first = await r.boot();
    expect(await first.promptAdvancedTipUnlock("general", r.adapter, place.chatId, place.threadId)).toBe(true);
    const callbackData = r.adapter.notifyAlert.mock.calls[0]![1].choices![0]!.id;
    const id = callbackData.split(":")[1]!;
    await r.close();

    const next = await r.boot();
    expect(next.pendingNonceButtons.get(id)?.deadline).toBeGreaterThan(Date.now());
    const apply = vi.spyOn(r.db, "unlockAdvancedTips");
    await next.handleTipUnlock({ ...place, callbackData, userId: "99" }, "tg", r.adapter);
    expect(next.durablePromptStore.latestClaim(id)).toBeNull();
    await next.handleTipUnlock({ ...place, callbackData, userId: "42" }, "tg", r.adapter);
    expect(apply).toHaveBeenCalledExactlyOnceWith("42", `${id}:1`);
    expect(r.db.advancedTipUnlockResult(`${id}:1`)).toBe("unlocked");
    expect(next.durablePromptStore.get(id)?.state).toBe("done");
    expect(r.adapter.editMessageRemoveButtons).toHaveBeenCalledExactlyOnceWith(
      place.chatId, place.messageId, expect.stringContaining("Advanced tips unlocked"), place.threadId,
    );
  } finally {
    await r.dispose();
  }
});

it("uses the owner's receipt after a crash between side effect and settlement, without re-arming or re-running", async () => {
  const r = rig();
  try {
    const first = await r.boot();
    await first.promptAdvancedTipUnlock("general", r.adapter, place.chatId, place.threadId);
    const callbackData = r.adapter.notifyAlert.mock.calls[0]![1].choices![0]!.id;
    const id = callbackData.split(":")[1]!;
    const taken = first.consumeNonceCallback(
      "tip-unlock:", /^tip-unlock:([0-9a-f]{32}):(unlock)$/,
      { ...place, callbackData, userId: "42" }, "tg", r.adapter,
    );
    expect(taken?.entry.durableClaim.executionKey).toBe(`${id}:1`);
    r.db.unlockAdvancedTips("42", taken.entry.durableClaim.executionKey);
    await r.close();

    const apply = vi.spyOn(r.db, "unlockAdvancedTips");
    const next = await r.boot();
    await vi.waitFor(() => expect(r.adapter.editMessageRemoveButtons).toHaveBeenCalledTimes(1));
    expect(apply).not.toHaveBeenCalled();
    expect(next.pendingNonceButtons.has(id)).toBe(false);
    expect(next.durablePromptStore.get(id)?.state).toBe("done");
  } finally {
    await r.dispose();
  }
});

it.each(["first card", "command"] as const)("recovers the same no-op result after the %s unlocked tips first", async (winner) => {
  const r = rig();
  try {
    const first = await r.boot();
    const trigger = async (number: number) => {
      expect(await first.promptAdvancedTipUnlock("general", r.adapter, place.chatId, place.threadId)).toBe(true);
      return {
        ...place,
        callbackData: r.adapter.notifyAlert.mock.calls[number - 1]![1].choices![0]!.id,
        messageId: String(80 + number),
        userId: "42",
      };
    };
    const early = await trigger(1);
    const later = await trigger(2);
    if (winner === "first card") await first.handleTipUnlock(early, "tg", r.adapter);
    else expect(r.db.unlockAdvancedTips("42")).toBe("unlocked");

    const laterId = later.callbackData.split(":")[1]!;
    const accepted = first.consumeNonceCallback(
      "tip-unlock:", /^tip-unlock:([0-9a-f]{32}):(unlock)$/, later, "tg", r.adapter,
    );
    const key = accepted.entry.durableClaim.executionKey;
    expect(r.db.unlockAdvancedTips("42", key)).toBe("already-unlocked");
    await r.close(); // Owner committed its no-op receipt but the prompt outcome was never written.

    const apply = vi.spyOn(r.db, "unlockAdvancedTips");
    const next = await r.boot();
    await vi.waitFor(() => expect(r.adapter.editMessageRemoveButtons).toHaveBeenCalledWith(
      place.chatId, later.messageId, expect.stringContaining("already unlocked"), place.threadId,
    ));
    expect(apply).not.toHaveBeenCalled();
    expect(next.pendingNonceButtons.has(laterId)).toBe(false);
    expect(next.durablePromptStore.get(laterId)?.state).toBe("done");
    expect(r.db.advancedTipUnlockResult(key)).toBe("already-unlocked");
  } finally {
    await r.dispose();
  }
});

it("answers a duplicate as busy, then reconciles a failed outcome write in the running Fleet", async () => {
  const r = rig();
  try {
    const fm = await r.boot();
    expect(await fm.promptAdvancedTipUnlock("general", r.adapter, place.chatId, place.threadId)).toBe(true);
    const callbackData = r.adapter.notifyAlert.mock.calls[0]![1].choices![0]!.id;
    const id = callbackData.split(":")[1]!;
    const apply = vi.spyOn(r.db, "unlockAdvancedTips");
    const duplicateNotice = vi.fn();
    vi.spyOn(fm.durablePromptStore, "record").mockImplementationOnce(() => {
      expect(r.db.advancedTipUnlockResult(`${id}:1`)).toBe("unlocked");
      void fm.handleTipUnlock({ ...place, callbackData, userId: "42", ack: duplicateNotice }, "tg", r.adapter);
      throw new Error("fixture outcome write interruption");
    });
    await fm.handleTipUnlock({ ...place, callbackData, userId: "42" }, "tg", r.adapter);
    expect(duplicateNotice).toHaveBeenCalledExactlyOnceWith("AgEnD is still handling an earlier press.");
    await vi.waitFor(() => expect(fm.durablePromptStore.get(id)?.state).toBe("done"));
    await vi.waitFor(() => expect(r.adapter.editMessageRemoveButtons).toHaveBeenCalledExactlyOnceWith(
      place.chatId, place.messageId, expect.stringContaining("Advanced tips unlocked"), place.threadId,
    ));
    expect(apply).toHaveBeenCalledExactlyOnceWith("42", `${id}:1`);
    expect(r.adapter.removeMessageButtons).not.toHaveBeenCalled();
  } finally {
    await r.dispose();
  }
});

it("uses Telegram's root address when the configured General thread is 1", async () => {
  const r = rig("1");
  try {
    const before = await r.boot();
    expect(await before.promptAdvancedTipUnlock("general", r.adapter, place.chatId, "1")).toBe(true);
    const callbackData = r.adapter.notifyAlert.mock.calls[0]![1].choices![0]!.id;
    const id = callbackData.split(":")[1]!;
    expect(before.durablePromptStore.get(id)?.place.threadId).toBeUndefined();
    await r.close();

    const after = await r.boot();
    await after.handleTipUnlock({ ...place, threadId: undefined, callbackData, userId: "42" }, "tg", r.adapter);
    expect(r.db.advancedTipUnlockResult(`${id}:1`)).toBe("unlocked");
  } finally {
    await r.dispose();
  }
});
