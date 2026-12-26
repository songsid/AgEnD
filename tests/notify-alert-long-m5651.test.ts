import { expect, it, vi } from "vitest";
import { getLocale, setLocale } from "../src/locale.js";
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
  const send = vi.fn(async (body: { content: string; components: { toJSON(): { components: { custom_id: string }[] } }[]; allowedMentions?: unknown }) => {
    if (body.content.length > 2000) throw new Error("Discord message too long");
    return { id: "7" };
  });
  const adapter = Object.assign(Object.create(DiscordAdapter.prototype), {
    guildId: "guild", _fetchTextChannel: async () => ({ send }),
  }) as DiscordAdapter;
  return { adapter, send };
}

function telegram() {
  const send = vi.fn(async (_chat: number, text: string, _options: { reply_markup: { inline_keyboard: unknown[][] }; entities?: unknown }) => {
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
  expect(components[0].toJSON().components.map(b => b.custom_id)).toEqual(choices.map(c => c.id));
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

it("leaves exact-limit messages and their formatting alone", async () => {
  const d = discord(), t = telegram();
  const discordAlert = prompt(2000), telegramAlert = prompt(4096);
  await d.adapter.notifyAlert("guild", discordAlert);
  await t.adapter.notifyAlert("-100123", telegramAlert);
  expect(d.send.mock.calls[0][0].content).toBe(discordAlert.message);
  expect(t.send.mock.calls[0][1]).toBe(telegramAlert.message);
});

it("keeps Discord's cut visible even inside spoilers and embedded fences", async () => {
  const { adapter, send } = discord();
  const alert = prompt(2601);
  alert.message = "||\n```sh\n" + alert.message + "\n```\n@everyone||";
  await adapter.notifyAlert("guild", alert);
  const body = send.mock.calls[0][0];
  expect(body.allowedMentions).toEqual({ parse: [] });
  expect(body.content.match(/```/g)).toHaveLength(2);
  expect(body.content).toContain(tail);
});

it("counts Discord's literal fences against the limit", async () => {
  const { adapter, send } = discord();
  for (const length of [1992, 1993]) {
    await adapter.notifyAlert("guild", { ...prompt(length), literalText: true });
  }
  expect(send.mock.calls[0][0].content).toBe(["```", prompt(1992).message, "```"].join("\n"));
  expect(send.mock.calls[1][0].content).toContain(tail);
});

it("does not attach stale Telegram text links to a clipped message", async () => {
  const { adapter, send } = telegram();
  await adapter.notifyAlert("-100123", prompt(4701), {
    textLinks: [{ offset: 2048, length: 4, url: "https://example.com" }],
  });
  expect(send.mock.calls[0][2].entities).toBeUndefined();
});

it.each(["en", "zh-TW"] as const)("marks the gap in %s without splitting astral characters", async locale => {
  const before = getLocale();
  setLocale(locale);
  try {
    const cue = locale === "en"
      ? "[… Middle omitted. Read the full prompt on the dashboard before you decide. …]"
      : "[… 已省略中間內容。請先在儀表板查看完整提示，再決定。 …]";
    for (const padding of ["", "a"]) {
      const d = discord(), t = telegram();
      const alert = { ...prompt(4701), message: padding + "🔐".repeat(2500) + padding };
      await d.adapter.notifyAlert("guild", alert);
      await t.adapter.notifyAlert("-100123", alert);
      for (const text of [d.send.mock.calls[0][0].content, t.send.mock.calls[0][1]]) {
        expect(text).toContain("\n" + cue + "\n");
        expect(text).not.toMatch(/[\uD800-\uDFFF]/u);
      }
    }
  } finally {
    setLocale(before);
  }
});

it.each(["en", "zh-TW"] as const)("posts the approval cue in %s even without a known refusal", async locale => {
  const before = getLocale();
  setLocale(locale);
  try {
    const cue = locale === "en"
      ? "[… Middle omitted. To approve, read the full prompt on the dashboard. …]"
      : "[… 已省略中間內容。要允許的話，請到儀表板看完整提示。 …]";
    const d = discord(), t = telegram();
    const alert = { ...prompt(4701), clippedApproval: true as const, choices: [] };
    await d.adapter.notifyAlert("guild", alert);
    await t.adapter.notifyAlert("-100123", alert);
    expect(d.send.mock.calls[0][0].content).toContain(cue);
    expect(d.send.mock.calls[0][0].components).toEqual([]);
    expect(t.send.mock.calls[0][1]).toContain(cue);
    expect(t.send.mock.calls[0][2].reply_markup).toBeUndefined();
  } finally {
    setLocale(before);
  }
});

it("a prompt's next step is cut like its first post, with the gap marked; another alert's edit is left as it was", async () => {
  const edit = vi.fn(async (_body: { content: string }) => undefined);
  const d = Object.assign(Object.create(DiscordAdapter.prototype), {
    guildId: "guild", _fetchTextChannel: async () => ({ messages: { fetch: async () => ({ edit }) } }),
  }) as DiscordAdapter;
  const editText = vi.fn(async (_chat: number, _message: number, _text: string) => undefined);
  const t = Object.assign(Object.create(TelegramAdapter.prototype), { editText }) as TelegramAdapter;
  await d.editAlert("guild", "7", { ...prompt(4701), clippedApproval: true });
  await t.editAlert("-100123", "7", { ...prompt(4701), clippedApproval: true });
  for (const [text, limit] of [[edit.mock.calls[0]![0].content, 2000], [editText.mock.calls[0]![2], 4096]] as const) {
    expect(text.length).toBeLessThanOrEqual(limit);
    expect(text).toContain(head);
    expect(text).toContain(tail);
    expect(text).toContain("To approve, read the full prompt on the dashboard");
  }
  await t.editAlert("-100123", "7", { ...prompt(4701), type: "cancel" });
  expect(editText.mock.calls[1]![2]).toBe(prompt(4701).message);
});
