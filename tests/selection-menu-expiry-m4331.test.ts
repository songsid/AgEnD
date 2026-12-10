import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { FleetManager } from "../src/fleet-manager.js";
import { t } from "../src/locale.js";

const homes: string[] = [];
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

const cases = [
  ["telegram", "model", "model.selection_expired"],
  ["discord", "model", "model.selection_expired"],
  ["telegram", "effort", "effort.selection_expired"],
  ["discord", "effort", "effort.selection_expired"],
  ["telegram", "backend", "backend.selection_expired"],
  ["discord", "backend", "backend.selection_expired"],
  ["telegram", "classic-backend", "classic.selection_expired"],
  ["telegram", "classic-mode", "classic.mode_selection_expired"],
  ["discord", "classic-mode", "classic.mode_selection_expired"],
] as const;

function rig(platform: "telegram" | "discord") {
  const home = mkdtempSync(join(tmpdir(), "agend-m4331-"));
  homes.push(home);
  const fm = new FleetManager(home) as any;
  const sendText = vi.fn().mockResolvedValue({ messageId: "reply" });
  const editMessageRemoveButtons = vi.fn().mockResolvedValue(undefined);
  const post = vi.fn<(text: string, choices: { id: string; label: string }[]) => Promise<string>>().mockResolvedValue("menu");
  const retireButtons = vi.fn().mockResolvedValue(undefined);
  const adapter = {
    id: platform, type: platform, sendText, editMessageRemoveButtons, editMessage: vi.fn().mockResolvedValue(undefined),
    promptUser: (chatId: string, text: string, choices: { id: string; label: string }[]) => post(text, choices),
  };
  fm.adapter = adapter;
  fm.adapters.set(platform, adapter);
  const slash = {
    channelId: "room", channelName: "Room", userId: "owner",
    respond: vi.fn().mockResolvedValue(undefined),
    ...(platform === "discord" && { respondChoices: post, respondButtons: post, retireButtons }),
  };
  fm.logger = { info() {}, warn() {}, error() {}, debug() {} };
  vi.spyOn(fm, "lifecyclePin").mockReturnValue(() => true);
  vi.spyOn(fm, "resolveSlashTarget").mockReturnValue("worker");
  vi.spyOn(fm, "isModelAdmin").mockReturnValue(true);
  vi.spyOn(fm, "menuClickStillCurrent").mockReturnValue(true);
  vi.spyOn(fm, "getModelOptions").mockResolvedValue([{ id: "sonnet", label: "Sonnet" }]);
  vi.spyOn(fm, "effortLevelsFor").mockReturnValue(["low", "high"]);
  vi.spyOn(fm, "resolveInstanceModel").mockReturnValue({ model: "sonnet", display: "Sonnet" });
  vi.spyOn(fm, "resolveInstanceEffort").mockReturnValue({ effort: "low", source: "instance" });
  vi.spyOn(fm, "validateClassicStart").mockReturnValue(undefined);
  vi.spyOn(fm, "canChooseFreeMode").mockReturnValue(false);
  vi.spyOn(fm, "getMissingBackendWarning").mockReturnValue(undefined);
  const switchModel = vi.spyOn(fm, "applyModel").mockResolvedValue("switched");
  const switchEffort = vi.spyOn(fm, "applyEffort").mockResolvedValue("switched");
  const switchBackend = vi.spyOn(fm, "applyBackendSwitch").mockResolvedValue("switched");
  const start = vi.spyOn(fm, "handleClassicStart").mockResolvedValue("started");
  async function press(callbackData: string, userId = "owner", editSelection?: (text: string, choices?: { id: string }[]) => Promise<string>, messageId = "menu") {
    const notice = vi.fn();
    const ack = (text?: string) => {
      if (!notice.mock.calls.length) notice(text);
    };
    const chatId = platform === "telegram" ? "room" : "guild";
    const threadId = platform === "discord" ? "room" : undefined;
    await fm.receiveAdapterCallback({ callbackData, chatId, threadId, messageId, userId, ack, editSelection }, platform, adapter, () => true);
    return notice;
  }
  return { fm, slash, adapter, post, retireButtons, editMessageRemoveButtons, sendText, switchModel, switchEffort, switchBackend, start, press };
}

async function openMenu(r: ReturnType<typeof rig>, platform: typeof cases[number][0], menu: typeof cases[number][1]) {
  if (menu === "model") {
    if (platform === "discord") await r.fm.handleModelSlash(r.slash, platform);
    else await r.fm.promptModelMenu("worker", "owner", "room", r.adapter, "room", undefined, platform);
  } else if (menu === "effort") {
    if (platform === "discord") await r.fm.handleEffortSlash(r.slash, platform);
    else await r.fm.promptEffortMenu("worker", "owner", "room", r.adapter, "room", undefined, platform);
  } else if (menu === "backend") {
    const place = { ...r.slash, instanceName: "worker", adapterId: platform, ...(platform === "telegram" && { adapter: r.adapter, adapterChatId: "room" }) };
    await r.fm.presentBackendStep(place, { kind: "confirm", text: "Switch?", from: "claude-code", plan: { backend: "codex" }, args: ["codex"] });
  } else if (menu === "classic-backend") {
    await r.fm.beginClassicBackendSelection(r.slash, r.adapter);
  } else {
    await r.fm.beginClassicModeSelection(r.slash, platform === "telegram" ? r.adapter : undefined, "codex", platform);
  }
  return r.post.mock.calls[0]![1].find(choice => !choice.id.endsWith(":__refresh__"))!.id;
}

it.each(cases)("%s %s retires at five minutes and answers an expired or post-restart press", async (platform, menu, expired) => {
  vi.useFakeTimers();
  const r = rig(platform);
  const choice = await openMenu(r, platform, menu);
  expect(await r.press(choice, "other")).toHaveBeenCalledExactlyOnceWith(t("menu.only_opener"));
  expect(await r.press(choice, "owner", undefined, "other-message")).toHaveBeenCalledExactlyOnceWith(t("menu.wrong_place"));
  expect(await rig(platform).press(choice)).toHaveBeenCalledExactlyOnceWith(t(expired));

  await vi.advanceTimersByTimeAsync(5 * 60_000 - 1);
  expect(r.retireButtons).not.toHaveBeenCalled();
  expect(r.editMessageRemoveButtons).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  if (platform === "discord") expect(r.retireButtons).toHaveBeenCalledExactlyOnceWith(t(expired));
  else expect(r.editMessageRemoveButtons).toHaveBeenCalledExactlyOnceWith(
    "room", "menu", t(expired), undefined,
  );
  expect(r.sendText).not.toHaveBeenCalled();
  expect(await r.press(choice)).toHaveBeenCalledExactlyOnceWith(t(expired));
  for (const effect of [r.switchModel, r.switchEffort, r.switchBackend, r.start]) expect(effect).not.toHaveBeenCalled();
});

it.each(cases)("%s %s claims a choice once and names the earlier answer", async (platform, menu) => {
  const r = rig(platform);
  vi.spyOn(r.fm, "backendTargetIs").mockReturnValue(true);
  const choice = await openMenu(r, platform, menu);
  expect(choice).toMatch(/^[a-z-]+:[0-9a-f]{32}:[a-zA-Z0-9_.-]+$/);
  await r.press(choice);
  const duplicate = await r.press(choice);
  expect(duplicate).toHaveBeenCalledExactlyOnceWith(t("prompt.reason.answered", "owner"));
  const effects = { model: r.switchModel, effort: r.switchEffort, backend: r.switchBackend, "classic-mode": r.start, "classic-backend": r.post };
  await vi.waitFor(() => expect(effects[menu]).toHaveBeenCalledTimes(menu === "classic-backend" ? 2 : 1));
});

it("bounds a long model callback and applies the original model ID", async () => {
  const r = rig("telegram");
  const model = "vendor/" + "model-name-".repeat(12);
  vi.spyOn(r.fm, "getModelOptions").mockResolvedValue([{ id: model, label: "Long model" }]);
  await openMenu(r, "telegram", "model");
  const choice = r.post.mock.calls[0]![1].find(button => button.label.includes("Long model"))!.id;
  expect(Buffer.byteLength(choice)).toBeLessThanOrEqual(64);
  await r.press(choice);
  await vi.waitFor(() => expect(r.switchModel).toHaveBeenCalledExactlyOnceWith("worker", model, { current: expect.any(Function) }));
});

it("binds a Telegram General menu to its root message and refuses another topic", async () => {
  const r = rig("telegram");
  await r.fm.promptEffortMenu("worker", "owner", "1", r.adapter, "room", "1", "telegram");
  const choice = r.post.mock.calls[0]![1][0]!.id;
  const ack = vi.fn();
  await r.fm.handleEffortSelection({ callbackData: choice, chatId: "room", threadId: "2", messageId: "menu", userId: "owner", ack }, "telegram");
  expect(ack).toHaveBeenCalledExactlyOnceWith(t("menu.wrong_place"));
  expect(r.switchEffort).not.toHaveBeenCalled();
  await r.press(choice);
  await vi.waitFor(() => expect(r.switchEffort).toHaveBeenCalledOnce());
});

it("retires a Telegram keyboard even if the post finishes after the menu expired", async () => {
  vi.useFakeTimers();
  const r = rig("telegram");
  let posted!: (id: string) => void;
  r.post.mockReturnValueOnce(new Promise(resolve => { posted = resolve; }));
  const opening = r.fm.promptEffortMenu("worker", "owner", "room", r.adapter, "room", undefined, "telegram");
  const choice = r.post.mock.calls[0]![1][0]!.id;
  await vi.advanceTimersByTimeAsync(5 * 60_000);
  expect(await r.press(choice)).toHaveBeenCalledExactlyOnceWith(t("effort.selection_expired"));
  expect(r.editMessageRemoveButtons).not.toHaveBeenCalled();
  posted("slow-menu");
  await opening;
  expect(r.editMessageRemoveButtons).toHaveBeenCalledExactlyOnceWith("room", "slow-menu", t("effort.selection_expired"), undefined);
});

it("rejects a mismatched Discord model refresh and lets the genuine click redraw and retire it", async () => {
  vi.useFakeTimers();
  const r = rig("discord");
  const catalog = vi.spyOn(r.fm, "getModelOptionsWithSource").mockResolvedValue({ models: [{ id: "sonnet", label: "Sonnet" }], source: "live" });
  await r.fm.handleModelSlash(r.slash, "discord");
  const freshEdit = vi.fn().mockResolvedValue("menu");
  const refresh = r.post.mock.calls[0]![1].find(c => c.id.endsWith(":__refresh__"))!.id;
  expect(await r.press(refresh, "owner", freshEdit, "different")).toHaveBeenCalledExactlyOnceWith(t("menu.wrong_place"));
  expect(catalog).not.toHaveBeenCalled();
  expect(freshEdit).not.toHaveBeenCalled();
  await r.press(refresh, "owner", freshEdit);
  expect(catalog).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(5 * 60_000);
  expect(freshEdit).toHaveBeenCalledTimes(2);
  expect(freshEdit.mock.calls[0]![2]).toBe("select");
  expect(freshEdit.mock.calls[1]).toEqual([t("model.selection_expired")]);
  expect(r.retireButtons).not.toHaveBeenCalled();
});

it.each([false, true])("checks the posted message and pending nonce after a slow post, expired=%s", async expired => {
  vi.useFakeTimers();
  const r = rig("telegram");
  let posted!: (id: string) => void;
  r.post.mockReturnValueOnce(new Promise(resolve => { posted = resolve; }));
  const opening = r.fm.promptEffortMenu("worker", "owner", "room", r.adapter, "room", undefined, "telegram");
  const choice = r.post.mock.calls[0]![1][0]!.id;
  const wrong = r.press(choice, "owner", undefined, "other-message");
  const genuine = r.press(choice, "owner", undefined, "slow-menu");
  expect(r.switchEffort).not.toHaveBeenCalled();
  if (expired) await vi.advanceTimersByTimeAsync(5 * 60_000);
  posted("slow-menu");
  await opening;
  expect(await wrong).toHaveBeenCalledExactlyOnceWith(t(expired ? "effort.selection_expired" : "menu.wrong_place"));
  await genuine;
  if (expired) expect(r.switchEffort).not.toHaveBeenCalled();
  else expect(r.switchEffort).toHaveBeenCalledExactlyOnceWith("worker", "low", { current: expect.any(Function) });
});
