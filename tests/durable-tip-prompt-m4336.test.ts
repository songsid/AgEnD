import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import type { AlertData } from "../src/channel/types.js";
import { FleetManager } from "../src/fleet-manager.js";
import { SchedulerDb } from "../src/scheduler/db.js";

const place = { chatId: "-100", threadId: "42", messageId: "81" };

function rig() {
  const dir = mkdtempSync(join(tmpdir(), "agend-durable-tip-"));
  const db = new SchedulerDb(join(dir, "scheduler.db"));
  const adapter = {
    id: "tg", type: "telegram",
    notifyAlert: vi.fn(async (_chat: string, _notice: AlertData) => place),
    editMessageRemoveButtons: vi.fn(async () => {}),
  };
  let current: any;
  const boot = async () => {
    current = new FleetManager(dir) as any;
    current.scheduler = { db };
    current.settingsGeneralRoute = () => ({
      adapterId: adapter.id, adapter, chatId: place.chatId, topic: place.threadId, current: () => true,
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
    expect(r.db.advancedTipUnlockApplied(`${id}:1`)).toBe(true);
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
