import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { DiscordAdapter } from "../src/channel/adapters/discord.js";
import { AccessManager } from "../src/channel/access-manager.js";

describe("Discord outbound reactions", () => {
  function adapterWith(client: unknown): DiscordAdapter {
    const adapter = Object.create(DiscordAdapter.prototype) as DiscordAdapter;
    Object.assign(adapter as any, { client });
    return adapter;
  }

  it.each(["react", "unreact"] as const)("%s rejects invalid route IDs before either transport", async method => {
    const valid = "1".repeat(17);
    const rest = { put: vi.fn(), delete: vi.fn() };
    const fetch = vi.fn();
    const adapter = adapterWith({ rest, channels: { fetch } });
    for (const invalid of ["../", valid + "?x", "", "42", "x".repeat(17)]) {
      await expect(adapter[method](valid, invalid, "👍")).rejects.toThrow("Invalid Discord");
      await expect(adapter[method](invalid, valid, "👍")).rejects.toThrow("Invalid Discord");
      await expect(adapter[method](valid, valid, "👍", invalid)).rejects.toThrow("Invalid Discord");
    }
    expect(rest.put).not.toHaveBeenCalled();
    expect(rest.delete).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([undefined, "3".repeat(17)])("keeps restricted edits in the pinned channel or thread %s", async thread => {
    const edit = vi.fn();
    const messages = { fetch: vi.fn().mockRejectedValueOnce(new Error("not here")).mockResolvedValue({ edit }) };
    const channels = { fetch: vi.fn().mockResolvedValue({ isTextBased: () => true, messages }) };
    const guilds = { fetch: vi.fn() };
    const adapter = adapterWith({ channels, guilds });
    const channel = "1".repeat(17), id = "2".repeat(17);
    await expect(adapter.editMessage(channel, "invalid", "hello", thread, { exactChannel: true })).rejects.toThrow("Invalid Discord");
    expect(channels.fetch).not.toHaveBeenCalled();
    await expect(adapter.editMessage(channel, id, "hello", thread, { exactChannel: true })).rejects.toThrow("not here");
    expect(guilds.fetch).not.toHaveBeenCalled();
    await adapter.editMessage(channel, id, "hello", thread, { exactChannel: true });
    expect(channels.fetch.mock.calls).toEqual([[thread ?? channel], [thread ?? channel]]);
    expect(edit).toHaveBeenCalledExactlyOnceWith("hello");
  });

  it.each([undefined, "3".repeat(17)])("validates edit IDs before channel or guild lookup (thread %s)", async thread => {
    const channels = { fetch: vi.fn() };
    const guilds = { fetch: vi.fn() };
    const adapter = adapterWith({ channels, guilds });
    for (const invalid of ["", "42", "2".repeat(17) + "?x", "../"]) {
      await expect(adapter.editMessage("guild", invalid, "hello", thread)).rejects.toThrow("Invalid Discord");
    }
    expect(channels.fetch).not.toHaveBeenCalled();
    expect(guilds.fetch).not.toHaveBeenCalled();
  });

  it("retains General's guild lookup for ID-only edits", async () => {
    const edit = vi.fn();
    const messages = { fetch: vi.fn().mockResolvedValue({ edit }) };
    const cache = { filter: () => new Map([["other", { messages }]]) };
    const adapter = adapterWith({ channels: { fetch: vi.fn().mockRejectedValue(new Error("not here")) },
      guilds: { fetch: vi.fn().mockResolvedValue({ channels: { cache } }) } });
    await adapter.editMessage("guild", "2".repeat(17), "hello");
    expect(edit).toHaveBeenCalledExactlyOnceWith("hello");
  });

  it("uses the exact topic thread and succeeds through the direct REST path", async () => {
    const put = vi.fn().mockResolvedValue(undefined);
    const adapter = adapterWith({ rest: { put } });

    await adapter.react("guild", "44444444444444444", "👍", "11111111111111111");

    expect(put).toHaveBeenCalledWith(
      "/channels/11111111111111111/messages/44444444444444444/reactions/%F0%9F%91%8D/@me",
    );
  });

  it("falls back safely when the direct REST reaction fails", async () => {
    const put = vi.fn().mockRejectedValue(new Error("stale route"));
    const react = vi.fn().mockResolvedValue(undefined);
    const fetchMessage = vi.fn().mockResolvedValue({ react });
    const fetchChannel = vi.fn().mockResolvedValue({
      isTextBased: () => true,
      messages: { fetch: fetchMessage },
    });
    const adapter = adapterWith({ rest: { put }, channels: { fetch: fetchChannel } });

    await expect(adapter.react("guild", "55555555555555555", "🫡", "22222222222222222")).resolves.toBeUndefined();
    expect(fetchChannel).toHaveBeenCalledWith("22222222222222222");
    expect(fetchMessage).toHaveBeenCalledWith("55555555555555555");
    expect(react).toHaveBeenCalledWith("🫡");
  });

  it("rejects instead of falsely returning ok when both reaction paths fail", async () => {
    const adapter = adapterWith({
      rest: { put: vi.fn().mockRejectedValue(new Error("REST denied")) },
      channels: { fetch: vi.fn().mockRejectedValue(new Error("channel unavailable")) },
    });

    await expect(adapter.react("guild", "44444444444444444", "👍", "11111111111111111"))
      .rejects.toThrow("Discord reaction failed: channel unavailable");
  });
});

describe("Discord outbound text confirmation", () => {
  it("awaits every chunk before returning the first real Discord message id", async () => {
    let resolveSecond!: (value: { id: string }) => void;
    const send = vi.fn()
      .mockResolvedValueOnce({ id: "discord-first" })
      .mockImplementationOnce(() => new Promise(resolve => { resolveSecond = resolve; }));
    const adapter = Object.create(DiscordAdapter.prototype) as DiscordAdapter;
    Object.assign(adapter as any, {
      _fetchTextChannel: vi.fn().mockResolvedValue({ send }),
    });

    const pending = adapter.sendText("channel", "abcdefgh", { chunkLimit: 4 });
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(2));
    let settled = false;
    void pending.then(() => { settled = true; });
    await Promise.resolve();
    expect(settled).toBe(false);

    resolveSecond({ id: "discord-second" });
    await expect(pending).resolves.toEqual({
      messageId: "discord-first",
      chatId: "channel",
      threadId: undefined,
    });
  });

  it("rejects the whole reply when a later chunk POST fails", async () => {
    const send = vi.fn()
      .mockResolvedValueOnce({ id: "discord-first" })
      .mockRejectedValueOnce(new Error("second chunk rejected"));
    const adapter = Object.create(DiscordAdapter.prototype) as DiscordAdapter;
    Object.assign(adapter as any, {
      _fetchTextChannel: vi.fn().mockResolvedValue({ send }),
    });

    await expect(adapter.sendText("channel", "abcdefgh", { chunkLimit: 4 }))
      .rejects.toThrow("second chunk rejected");
  });

  it("rejects an edit failure so a terminal-status caller can use its fallback", async () => {
    const adapter = Object.create(DiscordAdapter.prototype) as DiscordAdapter;
    Object.assign(adapter as any, {
      _fetchTextChannel: vi.fn().mockRejectedValue(new Error("topic unavailable")),
      readyClient: vi.fn().mockRejectedValue(new Error("gateway rebuilding")),
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    await expect(adapter.editMessage("guild", "2".repeat(17), "complete", "topic"))
      .rejects.toThrow("gateway rebuilding");
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("editMessage failed"));
    warn.mockRestore();
  });
});

describe("Discord inbound reaction listener", () => {
  it("registers add/remove and emits a sibling bot reaction", async () => {
    const dir = mkdtempSync(join(tmpdir(), "agend-discord-reaction-"));
    const access = new AccessManager({
      mode: "open",
      allowed_users: [],
      max_pending_codes: 0,
      code_expiry_minutes: 10,
    }, join(dir, "access.json"));
    const adapter = new DiscordAdapter({
      id: "discord",
      botToken: "test-token",
      accessManager: access,
      inboxDir: dir,
      guildId: "guild-1",
      registerCommands: false,
    });
    const client = (adapter as any).client;
    Object.defineProperty(client, "user", { value: { id: "self-bot" }, configurable: true });

    try {
      expect(client.listenerCount("messageReactionAdd")).toBeGreaterThan(0);
      expect(client.listenerCount("messageReactionRemove")).toBeGreaterThan(0);

      const seen = new Promise(resolve => adapter.once("reaction", resolve));
      client.emit("messageReactionAdd", {
        partial: false,
        message: {
          id: "message-3",
          channelId: "topic-3",
          guildId: "guild-1",
          author: { id: "self-bot" },
        },
        emoji: { name: "🎯", toString: () => "🎯" },
      }, {
        id: "sibling-bot",
        username: "sibling",
        bot: true,
      });

      await expect(seen).resolves.toMatchObject({
        adapterId: "discord",
        threadId: "topic-3",
        messageId: "message-3",
        userId: "sibling-bot",
        isBot: true,
        emoji: "🎯",
        action: "add",
      });
      expect(await seen).not.toHaveProperty("emojiId");

      for (const bot of [true, false]) {
        const removed = new Promise(resolve => adapter.once("reaction", resolve));
        client.emit("messageReactionRemove", {
          partial: false,
          message: { id: "m", channelId: "topic-3", guildId: "guild-1", author: { id: "self-bot" } },
          emoji: { name: "📸" },
        }, { id: "other", username: "same", bot });
        await expect(removed).resolves.toMatchObject({ emoji: "📸", action: "remove", isBot: bot });
      }

      // #1005: a server custom emoji carries its id — the name alone can be
      // renamed or shared, and the status filter matches configured ids.
      const custom = new Promise(resolve => adapter.once("reaction", resolve));
      client.emit("messageReactionAdd", {
        partial: false,
        message: { id: "message-4", channelId: "topic-3", guildId: "guild-1", author: { id: "self-bot" } },
        emoji: { name: "inbox", id: "111111111111111111", toString: () => "<:inbox:111111111111111111>" },
      }, { id: "sibling-bot", username: "sibling", bot: true });
      await expect(custom).resolves.toMatchObject({ emoji: "inbox", emojiId: "111111111111111111" });
    } finally {
      await adapter.stop();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
