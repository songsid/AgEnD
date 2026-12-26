import { expect, it, vi } from "vitest";
import { DiscordAdapter } from "../src/channel/adapters/discord.js";
import { TelegramAdapter } from "../src/channel/adapters/telegram.js";
import type { AlertData } from "../src/channel/types.js";

const choices = [{ id: "yes:nonce", label: "Allow" }, { id: "no:nonce", label: "Deny" }];
const head = "Allow this command? echo ";
const tail = " && delete-important-files";
function prompt(length: number): AlertData {
  return { type: "interactive_prompt", instanceName: "test", choices,
    message: head + "x".repeat(length - head.length - tail.length) + tail };
}

function discord() {
  const send = vi.fn(async (body) => {
    if (body.content.length > 2000) throw new Error("Discord message too long");
    return { id: "7" };
  });
  const adapter = Object.assign(Object.create(DiscordAdapter.prototype), {
    guildId: "guild", _fetchTextChannel: async () => ({ send }),
  }) as DiscordAdapter;
  return { adapter, send };
}

function telegram() {
  const send = vi.fn(async (_chat, text, _options) => {
    if (text.length > 4096) throw new Error("Telegram message too long");
    return { message_id: 7 };
  });
  const adapter = Object.assign(Object.create(TelegramAdapter.prototype), {
    bot: { api: { sendMessage: send } },
  }) as TelegramAdapter;
  return { adapter, send };
}

it("posts a 2601-character Discord prompt once with its command tail and buttons", async () => {
  const { adapter, send } = discord();
  const sent = await adapter.notifyAlert("guild", prompt(2601), { threadId: "42" });
  expect(sent).toEqual({ messageId: "7", chatId: "guild", threadId: "42" });
  expect(send).toHaveBeenCalledTimes(1);
  const { content, components } = send.mock.calls[0][0];
  expect(content).toContain(head);
  expect(content).toContain(tail);
  expect(components[0].toJSON().components.map((b: { custom_id: string }) => b.custom_id)).toEqual(choices.map(c => c.id));
});

it("posts a 4701-character Telegram prompt once with its command tail and buttons", async () => {
  const { adapter, send } = telegram();
  const sent = await adapter.notifyAlert("-100123", prompt(4701), { threadId: "42" });
  expect(sent).toEqual({ messageId: "7", chatId: "-100123", threadId: "42" });
  expect(send).toHaveBeenCalledTimes(1);
  const [, text, options] = send.mock.calls[0];
  expect(text).toContain(head);
  expect(text).toContain(tail);
  expect(options.reply_markup.inline_keyboard[0]).toEqual(choices.map(c => ({ text: c.label, callback_data: c.id })));
});
