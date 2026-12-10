import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DiscordAdapter } from "../src/channel/adapters/discord.js";
import { AccessManager } from "../src/channel/access-manager.js";

describe("Discord ClassicBot backend selection", () => {
  const dirs: string[] = [];
  const adapters: DiscordAdapter[] = [];

  afterEach(async () => {
    await Promise.all(adapters.splice(0).map(adapter => adapter.stop()));
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  function makeAdapter(): DiscordAdapter {
    const dir = join(tmpdir(), `agend-discord-select-${process.pid}-${Date.now()}`);
    dirs.push(dir);
    mkdirSync(dir, { recursive: true });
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
      guildId: "primary-guild",
      registerCommands: false,
    });
    adapters.push(adapter);
    return adapter;
  }

  it("routes the /start StringSelect callback before a secondary-guild channel is open", async () => {
    const adapter = makeAdapter();
    const callback = vi.fn();
    adapter.on("callback_query", callback);
    const deferUpdate = vi.fn().mockResolvedValue(undefined);

    (adapter as any).client.emit("interactionCreate", {
      isButton: () => false,
      isStringSelectMenu: () => true,
      customId: "classic-start-backend",
      values: ["classic-backend:abc123:codex"],
      guildId: "allowed-secondary-guild",
      channelId: "new-classic-channel",
      message: { id: "menu-message" },
      user: { id: "owner" },
      deferUpdate,
    });

    await vi.waitFor(() => expect(callback).toHaveBeenCalledOnce());
    expect(deferUpdate).toHaveBeenCalledOnce();
    expect(callback).toHaveBeenCalledWith({
      callbackData: "classic-backend:abc123:codex",
      chatId: "primary-guild",
      threadId: "new-classic-channel",
      messageId: "menu-message",
      userId: "owner",
      ack: expect.any(Function),
    });
  });

  it("still rejects unrelated select menus from unopened secondary-guild channels", async () => {
    const adapter = makeAdapter();
    const callback = vi.fn();
    adapter.on("callback_query", callback);

    (adapter as any).client.emit("interactionCreate", {
      isButton: () => false,
      isStringSelectMenu: () => true,
      customId: "unrelated-menu",
      values: ["anything"],
      guildId: "secondary-guild",
      channelId: "closed-channel",
      message: { id: "menu-message" },
      user: { id: "owner" },
      deferUpdate: vi.fn().mockResolvedValue(undefined),
    });

    await new Promise(resolve => setTimeout(resolve, 0));
    expect(callback).not.toHaveBeenCalled();
  });

  it("can redraw and retire an ephemeral model menu through its fresh click", async () => {
    const adapter = makeAdapter();
    const callback = vi.fn();
    adapter.on("callback_query", callback);
    const editReply = vi.fn().mockResolvedValue({ id: "menu-message" });
    (adapter as any).client.emit("interactionCreate", {
      isButton: () => false,
      isStringSelectMenu: () => true,
      customId: "classic-start-backend",
      values: ["model-select:aa11bb22cc33:__refresh__"],
      guildId: "primary-guild",
      channelId: "room",
      user: { id: "owner" },
      message: { id: "menu-message", flags: { has: () => true } },
      deferUpdate: vi.fn().mockResolvedValue(undefined),
      editReply,
    });
    await vi.waitFor(() => expect(callback).toHaveBeenCalledOnce());
    const { editSelection } = callback.mock.calls[0]![0];
    await expect(editSelection("Model menu", [{ id: "model-select:112233445566:sonnet", label: "Sonnet" }], "select")).resolves.toBe("menu-message");
    expect(editReply.mock.calls[0]![0].components[0].toJSON().components[0]).toMatchObject({
      type: 3, options: [{ label: "Sonnet", value: "model-select:112233445566:sonnet" }],
    });
    await editSelection("Model selection expired.");
    expect(editReply).toHaveBeenLastCalledWith({ content: "Model selection expired.", components: [], allowedMentions: { parse: [] } });
  });

  it("routes an old backend confirmation for a private answer before the channel reopens", async () => {
    const adapter = makeAdapter();
    const callback = vi.fn();
    adapter.on("callback_query", callback);
    const customId = "backend-select:aa11bb22cc33:0";
    (adapter as any).client.emit("interactionCreate", {
      isButton: () => true,
      customId,
      guildId: "secondary-guild",
      channelId: "closed-channel",
      user: { id: "owner", username: "owner", bot: false },
      message: { id: "menu-message" },
      deferUpdate: vi.fn().mockResolvedValue(undefined),
    });
    await vi.waitFor(() => expect(callback).toHaveBeenCalledOnce());
    expect(callback).toHaveBeenCalledWith(expect.objectContaining({ callbackData: customId, ack: expect.any(Function) }));
  });
});
