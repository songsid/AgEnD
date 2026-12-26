import { describe, expect, it, vi } from "vitest";
import { DiscordAdapter, buttonRows } from "../src/channel/adapters/discord.js";
import { TelegramAdapter } from "../src/channel/adapters/telegram.js";
import type { AlertData, Choice } from "../src/channel/types.js";

type TelegramRow = Array<{ text: string; callback_data: string }>;
type TelegramKeyboard = { inline_keyboard: TelegramRow[] };

function makeTelegram() {
  const adapter = Object.create(TelegramAdapter.prototype) as TelegramAdapter;
  const sendMessage = vi.fn(async (_chatId: number, _text: string, _opts?: { reply_markup?: TelegramKeyboard }) => ({ message_id: 101 }));
  const editMessageText = vi.fn(async (_chatId: number, _messageId: number, _text: string, _opts?: { reply_markup?: TelegramKeyboard }) => undefined);
  (adapter as unknown as { bot: { api: { sendMessage: typeof sendMessage; editMessageText: typeof editMessageText } } }).bot = {
    api: { sendMessage, editMessageText },
  };
  return { adapter, sendMessage, editMessageText };
}

function makeDiscord() {
  const send = vi.fn(async (_payload: { content: string; components: Array<{ toJSON(): { components: Array<{ custom_id: string; label: string }> } }> }) => ({ id: "m1" }));
  const edit = vi.fn(async (_payload: { content: string; components: Array<{ toJSON(): { components: Array<{ custom_id: string; label: string }> } }> }) => undefined);
  const adapter = Object.create(DiscordAdapter.prototype) as DiscordAdapter;
  Object.assign(adapter as unknown as Record<string, unknown>, {
    guildId: "g1",
    _fetchTextChannel: async () => ({
      send,
      messages: { fetch: async () => ({ edit }) },
    }),
  });
  return { adapter, send, edit };
}

function makeChoices(labels: string[], prefix = "btn"): Choice[] {
  return labels.map((label, i) => ({ id: `${prefix}:${i}`, label }));
}

function assertPreservedAndBounded(rows: TelegramRow[], expected: Choice[], maxPerRow = 8) {
  expect(rows.length).toBeGreaterThan(0);
  for (const row of rows) {
    expect(row.length).toBeGreaterThanOrEqual(1);
    expect(row.length).toBeLessThanOrEqual(maxPerRow);
  }
  expect(rows.flat()).toEqual(expected.map((c) => ({ text: c.label, callback_data: c.id })));
}

describe("M-5652: Telegram alert keyboards wrap into rows in notifyAlert and editAlert", () => {
  it("wraps 10 short buttons in notifyAlert into multiple rows (max 5/row, never >8) preserving order and labels", async () => {
    const { adapter, sendMessage } = makeTelegram();
    const choices = makeChoices(Array.from({ length: 10 }, (_, i) => String(i + 1)), "opt");
    const alert: AlertData = { type: "interactive_prompt", instanceName: "dev", message: "Choose an option", choices };

    await adapter.notifyAlert("-100123", alert);

    const rows = sendMessage.mock.calls[0]![2]!.reply_markup!.inline_keyboard;
    assertPreservedAndBounded(rows, choices, 8);
    expect(rows.length).toBeGreaterThan(1);
    expect(rows.map((r) => r.length)).toEqual([5, 5]);
  });

  it("wraps 10 medium-label buttons in notifyAlert by label length without cramping", async () => {
    const { adapter, sendMessage } = makeTelegram();
    const choices = makeChoices(Array.from({ length: 10 }, (_, i) => `Option ${i + 1}`), "opt");
    const alert: AlertData = { type: "interactive_prompt", instanceName: "dev", message: "Choose an option", choices };

    await adapter.notifyAlert("-100123", alert);

    const rows = sendMessage.mock.calls[0]![2]!.reply_markup!.inline_keyboard;
    assertPreservedAndBounded(rows, choices, 8);
    expect(rows.length).toBeGreaterThanOrEqual(4);
    expect(Math.max(...rows.map((r) => r.length))).toBeLessThanOrEqual(3);
  });

  it("wraps 12 short buttons in editAlert into multiple rows preserving order and labels", async () => {
    const { adapter, editMessageText } = makeTelegram();
    const choices = makeChoices(Array.from({ length: 12 }, (_, i) => String(i + 1)), "ack");
    const alert: AlertData = { type: "needs_you", instanceName: "", message: "Needs you", choices };

    await adapter.editAlert("-100123", "55", alert);

    const rows = editMessageText.mock.calls[0]![3]!.reply_markup!.inline_keyboard;
    assertPreservedAndBounded(rows, choices, 8);
    expect(rows.length).toBeGreaterThan(1);
    expect(rows.map((r) => r.length)).toEqual([5, 5, 2]);
  });

  it("wraps 12 realistic Needs-you buttons (EN and zh-TW long labels) in editAlert and notifyAlert without exceeding 8/row", async () => {
    const { adapter, sendMessage, editMessageText } = makeTelegram();
    const labels = [
      "Got it · Claude Default",
      "Acknowledge all 3 · dev-alpha",
      "Acknowledge dev-beta",
      "Acknowledge dev-gamma",
      "✅ Confirm M-1001",
      "↩️ Send back M-1001",
      "💬 Answer M-1002",
      "知道了 · Claude 預設",
      "全部確認（4 則）· dev-delta",
      "✅ 確認 M-1003",
      "↩️ 退回 M-1003",
      "💬 回覆 M-1004",
    ];
    const choices = makeChoices(labels, "ny");
    const alert: AlertData = { type: "needs_you", instanceName: "", message: "Needs you (12)", choices };

    await adapter.notifyAlert("-100123", alert);
    await adapter.editAlert("-100123", "77", alert);

    const postRows = sendMessage.mock.calls[0]![2]!.reply_markup!.inline_keyboard;
    const editRows = editMessageText.mock.calls[0]![3]!.reply_markup!.inline_keyboard;
    assertPreservedAndBounded(postRows, choices, 8);
    assertPreservedAndBounded(editRows, choices, 8);
    expect(editRows).toEqual(postRows);
    expect(postRows.length).toBeGreaterThanOrEqual(6);
    // Long labels must get their own row instead of being squished side-by-side.
    expect(postRows.find((r) => r.some((b) => b.text === "Acknowledge all 3 · dev-alpha"))).toHaveLength(1);
    expect(postRows.find((r) => r.some((b) => b.text === "全部確認（4 則）· dev-delta"))).toHaveLength(1);
  });

  it("packs short siblings together while isolating an ultra-long label on its own row", async () => {
    const { adapter, sendMessage } = makeTelegram();
    const choices = makeChoices([
      "Yes",
      "No",
      "1. Allow this very long shell command across the whole workspace permanently",
      "Skip",
      "Back",
    ], "mix");
    await adapter.notifyAlert("-100123", { type: "interactive_prompt", instanceName: "dev", message: "Approve?", choices });

    const rows = sendMessage.mock.calls[0]![2]!.reply_markup!.inline_keyboard;
    assertPreservedAndBounded(rows, choices, 8);
    expect(rows.map((r) => r.map((b) => b.text))).toEqual([
      ["Yes", "No"],
      ["1. Allow this very long shell command across the whole workspace permanently"],
      ["Skip", "Back"],
    ]);
  });

  it("preserves 2-per-row layout for login alerts in both notifyAlert and editAlert, and keeps empty editAlert markup", async () => {
    const { adapter, sendMessage, editMessageText } = makeTelegram();
    const choices = makeChoices(["Antigravity", "Claude", "Codex", "Grok", "Kiro", "Muse", "OpenCode", "OpenCode 2"], "login");
    const alert: AlertData = { type: "login", instanceName: "general", message: "Pick backend", choices };

    await adapter.notifyAlert("-100123", alert);
    await adapter.editAlert("-100123", "88", alert);
    await adapter.editAlert("-100123", "89", { type: "cancel", instanceName: "dev", message: "done", choices: [] });

    const postRows = sendMessage.mock.calls[0]![2]!.reply_markup!.inline_keyboard;
    const editRows = editMessageText.mock.calls[0]![3]!.reply_markup!.inline_keyboard;
    expect(postRows.map((r) => r.length)).toEqual([2, 2, 2, 2]);
    expect(editRows).toEqual(postRows);
    expect(editMessageText.mock.calls[1]![3]!.reply_markup!.inline_keyboard.flat()).toEqual([]);
  });

  it("keeps Discord alert button rows unchanged (5 per row, same order and labels for 10 and 12 buttons)", async () => {
    const { adapter, send, edit } = makeDiscord();
    const ten = makeChoices(Array.from({ length: 10 }, (_, i) => `Option ${i + 1}`), "opt");
    const twelve = makeChoices(Array.from({ length: 12 }, (_, i) => `Ack ${i + 1}`), "ack");

    await adapter.notifyAlert("g1", { type: "interactive_prompt", instanceName: "dev", message: "Choose", choices: ten }, { threadId: "c1" });
    await adapter.editAlert("g1", "m1", { type: "needs_you", instanceName: "", message: "Needs you", choices: twelve }, { threadId: "c1" });

    const sentRows = send.mock.calls[0]![0].components.map((r) => r.toJSON().components);
    const editedRows = edit.mock.calls[0]![0].components.map((r) => r.toJSON().components);
    expect(sentRows.map((r) => r.length)).toEqual([5, 5]);
    expect(sentRows.flat().map((b) => ({ id: b.custom_id, label: b.label }))).toEqual(ten);
    expect(editedRows.map((r) => r.length)).toEqual([5, 5, 2]);
    expect(editedRows.flat().map((b) => ({ id: b.custom_id, label: b.label }))).toEqual(twelve);
    expect(buttonRows(twelve).map((r) => r.toJSON().components.length)).toEqual([5, 5, 2]);
  });
});
