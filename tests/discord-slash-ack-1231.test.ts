/**
 * #1231: Discord slash commands often showed "The application did not respond".
 *
 * A slash command must be acknowledged within 3 s of being sent. The adapter
 * now acknowledges before anything else, never drops a failed acknowledgement
 * silently (it says so and does not run the command, which a retry would
 * otherwise run twice), logs where a slow acknowledgement spent its time, and
 * the fleet logs event-loop stalls long enough to eat that window.
 *
 * Real DiscordAdapter (its own interactionCreate handler) with a fake
 * interaction; no gateway, no network. The event-loop watch is fed a fake
 * histogram.
 */
import { mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ChannelType, MessageFlags } from "discord.js";
import { DiscordAdapter } from "../src/channel/adapters/discord.js";
import { AccessManager } from "../src/channel/access-manager.js";
import { startEventLoopWatch, type LoopDelayHistogram } from "../src/event-loop-watch.js";
import { validateFleetConfig } from "../src/config-validator.js";

import { FleetManager } from "../src/fleet-manager.js";

const GUILD = "900000000000000001";
const NOW = 1_800_000_000_000;
const dirs: string[] = [];
const adapters: DiscordAdapter[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await Promise.all(adapters.splice(0).map(a => a.stop()));
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function setup(now: () => number = () => NOW) {
  const dir = join(tmpdir(), `agend-1231-${process.pid}-${Date.now()}-${dirs.length}`);
  mkdirSync(dir, { recursive: true });
  dirs.push(dir);
  const adapter = new DiscordAdapter({
    id: "discord",
    botToken: "test-token",
    accessManager: new AccessManager({ mode: "open", allowed_users: [], max_pending_codes: 0, code_expiry_minutes: 10 }, join(dir, "access.json")),
    inboxDir: dir,
    guildId: GUILD,
    registerCommands: false,
    now,
  } as any);
  adapters.push(adapter);
  const commands: any[] = [];
  adapter.on("slash_command", data => commands.push(data));
  return { adapter, commands };
}

/** A slash command whose every read is recorded, in order, next to the acknowledgement. */
function slash(commandName: string, over: Record<string, unknown> = {}) {
  const order: string[] = [];
  const deferReply = vi.fn(async (_opts?: unknown) => { order.push("defer"); });
  const followUp = vi.fn(async (_opts: unknown) => undefined);
  const send = vi.fn(async (_text: string) => undefined);
  const interaction: Record<string, unknown> = {
    isButton: () => false,
    isStringSelectMenu: () => false,
    isChatInputCommand: () => true,
    commandName,
    guildId: GUILD,
    channelId: "ops-channel",
    createdTimestamp: NOW - 200,
    get channel() { order.push("channel"); return { name: "ops", send }; },
    get user() { order.push("user"); return { id: "u-1", username: "alice" }; },
    options: {
      get data() { order.push("options.data"); return [{ name: "mode", value: "x" }]; },
      getString: (name: string) => { order.push(`getString:${name}`); return name === "mode" ? "full" : "hello"; },
    },
    deferReply,
    followUp,
    ...over,
  };
  return { interaction, order, deferReply, followUp, send };
}

const emit = (adapter: DiscordAdapter, interaction: unknown) => (adapter as any).client.emit("interactionCreate", interaction);

describe("the acknowledgement comes first (#1231)", () => {
  it.each(["status", "chat", "restart"])("/%s: nothing but its kind is read before deferReply", async command => {
    const { adapter, commands } = setup();
    const s = slash(command);
    emit(adapter, s.interaction);
    await vi.waitFor(() => expect(commands).toHaveLength(1));
    const deferAt = s.order.indexOf("defer");
    expect(deferAt).toBeGreaterThanOrEqual(0);
    // Before it: at most the restart mode, which decides public vs private.
    expect(s.order.slice(0, deferAt).every(r => r === "getString:mode")).toBe(true);
    expect(s.order.slice(deferAt)).toEqual(expect.arrayContaining(["channel", "user"]));
  });

  it("which commands are public is unchanged: /chat, /update and a full /restart; the rest private", async () => {
    const kinds: Record<string, unknown> = {};
    for (const [command, mode] of [["chat", null], ["update", null], ["restart", "full"], ["restart", "instance"], ["status", null], ["login", null]] as const) {
      const { adapter, commands } = setup();
      const s = slash(command, { options: { data: [], getString: (n: string) => (n === "mode" ? mode : "x") } });
      emit(adapter, s.interaction);
      await vi.waitFor(() => expect(commands).toHaveLength(1));
      kinds[`${command}${mode ? `:${mode}` : ""}`] = s.deferReply.mock.calls[0]![0];
    }
    expect(kinds).toEqual({
      chat: {}, update: {}, "restart:full": {},
      "restart:instance": { flags: MessageFlags.Ephemeral },
      status: { flags: MessageFlags.Ephemeral },
      login: { flags: MessageFlags.Ephemeral },
    });
  });
});

describe("a failed acknowledgement is never silent, and the command is not run (#1231)", () => {
  it("expired (10062): not run; the user is told privately, or in the channel if that fails too", async () => {
    const { adapter, commands } = setup();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const expired = Object.assign(new Error("Unknown interaction"), { code: 10062 });
    const s = slash("status", { createdTimestamp: NOW - 3_400 });
    s.deferReply.mockRejectedValue(expired);
    s.followUp.mockRejectedValue(new Error("Unknown Webhook"));
    emit(adapter, s.interaction);
    await vi.waitFor(() => expect(s.send).toHaveBeenCalledOnce());
    expect(commands).toEqual([]);
    expect(s.followUp).toHaveBeenCalledWith(expect.objectContaining({ flags: MessageFlags.Ephemeral }));
    const notice = s.send.mock.calls[0]![0];
    expect(notice).toContain("<@u-1>");
    expect(notice).toContain("/status");
    expect(notice).toContain("3.4");
    expect(JSON.stringify(warn.mock.calls)).toContain("could not be acknowledged");
  });

  it("a private follow-up that lands is enough: nothing is posted in the channel", async () => {
    const { adapter, commands } = setup();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const s = slash("status");
    s.deferReply.mockRejectedValue(new Error("socket hang up"));
    emit(adapter, s.interaction);
    await vi.waitFor(() => expect(s.followUp).toHaveBeenCalledOnce());
    await new Promise(r => setTimeout(r, 10));
    expect(s.send).not.toHaveBeenCalled();
    expect(commands).toEqual([]);
  });

  it("already acknowledged (40060) by another session of this bot: not run here, and no notice", async () => {
    const { adapter, commands } = setup();
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    const s = slash("status");
    s.deferReply.mockRejectedValue(Object.assign(new Error("already acknowledged"), { code: 40060 }));
    emit(adapter, s.interaction);
    await vi.waitFor(() => expect(JSON.stringify(info.mock.calls)).toContain("another session"));
    await new Promise(r => setTimeout(r, 10));
    expect(commands).toEqual([]);
    expect(s.followUp).not.toHaveBeenCalled();
    expect(s.send).not.toHaveBeenCalled();
  });
});

describe("a slow acknowledgement says where the time went (#1231)", () => {
  it("over half the window: logged with the delivery and acknowledgement shares", async () => {
    let now = NOW;
    const { adapter, commands } = setup(() => now);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const s = slash("status", { createdTimestamp: NOW - 1_200 });
    s.deferReply.mockImplementation(async () => { now += 500; });
    emit(adapter, s.interaction);
    await vi.waitFor(() => expect(commands).toHaveLength(1));
    const line = JSON.stringify(warn.mock.calls);
    expect(line).toContain("acknowledged 1700ms after it was sent");
    expect(line).toContain("1200ms before AgEnD saw it");
    expect(line).toContain("500ms to acknowledge");
  });

  it("a fast one is quiet", async () => {
    const { adapter, commands } = setup();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    emit(adapter, slash("status").interaction);
    await vi.waitFor(() => expect(commands).toHaveLength(1));
    expect(JSON.stringify(warn.mock.calls)).not.toContain("acknowledged");
  });
});

describe("event-loop stalls are logged (#1231)", () => {
  function histogram(maxMs: number): LoopDelayHistogram & { resets: number } {
    return {
      max: maxMs * 1e6, mean: 5e6, percentile: () => maxMs * 0.9 * 1e6,
      resets: 0, reset() { this.resets++; }, enable: () => true, disable: () => true,
    };
  }

  it("a stall of a second or more is a warning with its length; shorter ones are not", () => {
    const warn = vi.fn();
    const long = histogram(1_400);
    const watch = startEventLoopWatch({ logger: { warn }, histogram: long, intervalMs: 3_600_000 });
    expect(watch.check()).toBe(1_400);
    expect(warn).toHaveBeenCalledWith(expect.objectContaining({ maxMs: 1_400 }), expect.stringContaining("Event loop stalled for 1400ms"));
    expect(long.resets).toBe(1);
    watch.stop();
    const quiet = vi.fn();
    const short = histogram(999);
    const watch2 = startEventLoopWatch({ logger: { warn: quiet }, histogram: short, intervalMs: 3_600_000 });
    watch2.check();
    expect(quiet).not.toHaveBeenCalled();
    expect(short.resets).toBe(1);
    watch2.stop();
  });

  it("a real loop blocked for 1.2s is caught by the real histogram", () => {
    const warn = vi.fn();
    const watch = startEventLoopWatch({ logger: { warn }, intervalMs: 3_600_000 });
    return new Promise<void>(resolve => setTimeout(() => {
      const until = Date.now() + 1_200;
      while (Date.now() < until) { /* block the loop */ }
      setTimeout(() => {
        expect(watch.check()).toBeGreaterThanOrEqual(1_000);
        expect(warn).toHaveBeenCalledOnce();
        watch.stop();
        resolve();
      }, 50);
    }, 50));
  });
});

describe("one bot token per connection (#1231)", () => {
  const config = (envs: string[]) => ({
    channels: envs.map((env, i) => ({ id: `c${i}`, type: "discord", bot_token_env: env, group_id: "1" })),
    instances: {},
  });
  const tokenWarnings = (cfg: unknown) => validateFleetConfig(cfg as any).warnings?.filter((w: any) => /same bot token/.test(w.message)) ?? [];

  it("two connections naming the same token env: warned", () => {
    expect(tokenWarnings(config(["A_TOKEN", "A_TOKEN"]))).toHaveLength(1);
  });

  it("two env vars holding the same token: warned too", () => {
    vi.stubEnv("A_TOKEN_1231", "same-value");
    vi.stubEnv("B_TOKEN_1231", "same-value");
    expect(tokenWarnings(config(["A_TOKEN_1231", "B_TOKEN_1231"]))).toHaveLength(1);
  });

  it("different tokens: no warning", () => {
    vi.stubEnv("A_TOKEN_1231", "one");
    vi.stubEnv("B_TOKEN_1231", "two");
    expect(tokenWarnings(config(["A_TOKEN_1231", "B_TOKEN_1231"]))).toEqual([]);
  });
});

describe("Discord slash and component placement", () => {
  it.each([["channel", "800000000000000002"], ["thread", "800000000000000003"]])(
    "retains the guild and actual %s across command, button and select ingress", async (kind, channelId) => {
      const isThread = kind === "thread";
      const parent = isThread ? { id: "800000000000000002", type: ChannelType.GuildText } : null;
      const channel = { id: channelId, name: kind, type: isThread ? ChannelType.PublicThread : ChannelType.GuildText,
        parent, parentId: parent?.id ?? null, isThread: () => isThread };
      const { adapter, commands } = setup();
      const callback = vi.fn();
      adapter.on("callback_query", callback);
      for (const command of ["update", "restart", "clear", "tips", "model", "effort", "backend", "login", "start"]) {
        const value = command === "start" ? [{ name: "backend", value: "codex" }] :
          command === "restart" ? [{ name: "mode", value: "full" }] : [];
        emit(adapter, slash(command, { channel, channelId, user: { id: "700000000000000004", username: "tester" }, editReply: vi.fn().mockResolvedValue({ id: "600000000000000005" }),
          options: { data: value, getString: (name: string) => value.find(opt => opt.name === name)?.value ?? null } }).interaction);
        await vi.waitFor(() => expect(commands.at(-1)).toMatchObject({ command, guildId: GUILD, channelId }));
      }
      // Use the emitted command, including its response method, where Fleet records the update card.
      const fm = new FleetManager(dirs.at(-1)!) as any;
      fm.fleetConfig = { instances: {}, channels: [{ id: adapter.id, type: "discord", group_id: GUILD }] };
      fm.adapters.set(adapter.id, adapter);
      vi.spyOn(fm, "fleetAdminGate").mockReturnValue("ok");
      const card = vi.spyOn(fm, "showUpdateCard").mockResolvedValue(null);
      await fm.handleUpdateSlash(commands.find(c => c.command === "update"), adapter.id);
      expect(card).toHaveBeenCalledWith(expect.objectContaining({ adapterId: adapter.id, chatId: GUILD, threadId: channelId }));
      const update = commands.find(c => c.command === "update");
      vi.spyOn(fm, "refuseImmediateUpdate").mockReturnValue(null);
      vi.spyOn(fm, "refreshUpdateOffer").mockResolvedValue(undefined);
      vi.spyOn(fm, "beginUpdateRun").mockImplementation(() => {});
      // S-315: the launch takes the progress message's address (the claimed marker, or a plain one when busy).
      const launch = vi.spyOn(fm, "launchChatUpdate").mockResolvedValue(undefined);
      await fm.handleUpdateSlash({ ...update, options: { now: true } }, adapter.id);
      expect(launch.mock.calls[0]?.[1]).toEqual({ adapter, chatId: GUILD, threadId: channelId, messageId: "600000000000000005" });
      const event = (name: string) => commands.find(c => c.command === name);
      vi.spyOn(fm, "isModelAdmin").mockReturnValue(true);
      vi.spyOn(fm, "isFleetAdmin").mockReturnValue(true);
      vi.spyOn(fm, "resolveSlashTarget").mockReturnValue("worker");
      vi.spyOn(fm, "getGroupIdForInstance").mockReturnValue(GUILD);
      const clear = vi.spyOn(fm, "promptClearConfirmation").mockResolvedValue(null);
      await fm.handleClearSlash(event("clear"), adapter.id);
      expect(clear).toHaveBeenCalledWith("worker", channelId, adapter, GUILD, channelId);
      const tip = vi.spyOn(fm, "promptTip").mockResolvedValue("empty");
      await fm.handleTipsSlash(event("tips"), adapter.id);
      expect(tip).toHaveBeenCalledWith("worker", adapter, GUILD, channelId);
      const restart = vi.spyOn(fm, "requestFullRestart").mockResolvedValue(true);
      await fm.handleRestartSlash(event("restart"), adapter.id);
      expect(restart).toHaveBeenCalledWith(adapter, GUILD, channelId, "600000000000000005");
      const backend = vi.spyOn(fm, "beginBackendCommand").mockResolvedValue(undefined);
      await fm.handleBackendSlash(event("backend"), adapter.id);
      expect(backend).toHaveBeenCalledWith(expect.objectContaining({ adapterId: adapter.id, channelId }), []);
      vi.spyOn(fm, "validateClassicStart").mockReturnValue(null);
      const start = vi.spyOn(fm, "openClassicModeMenu").mockResolvedValue(undefined);
      await fm.handleClassicStartSlash(event("start"), adapter.id);
      expect(start).toHaveBeenCalledWith(expect.objectContaining({ adapterId: adapter.id, channelId, guildId: GUILD }), "codex");
      vi.spyOn(fm, "getModelOptions").mockResolvedValue([{ id: "fixture-model", label: "Fixture model" }]);
      vi.spyOn(fm, "effortLevelsFor").mockReturnValue(["high"]);
      for (const [command, handler] of [
        ["model", "handleModelSlash"],
        ["effort", "handleEffortSlash"],
      ] as const) {
        await fm[handler](event(command), adapter.id);
        const entries = [...fm.pendingNonceButtons.values()].filter((entry: any) => entry.prefix === command + "-select:");
        expect(entries, command).toHaveLength(1);
        expect(entries[0]).toMatchObject({ chatId: channelId, adapterId: adapter.id });
        clearTimeout(entries[0].timer);
      }
      const place = { guildId: GUILD, channel, channelId, user: { id: "700000000000000004" },
        message: { id: "600000000000000005", channel, channelId }, deferUpdate: vi.fn().mockResolvedValue(undefined) };
      for (const button of [true, false]) {
        const value = button ? "update-card:fixture:when-idle" : "classic-backend:fixture:codex";
        emit(adapter, { ...place, isButton: () => button, isStringSelectMenu: () => !button,
          customId: button ? value : "classic-start-backend", values: [value] });
        await vi.waitFor(() => expect(callback).toHaveBeenLastCalledWith(expect.objectContaining({
          callbackData: value, chatId: GUILD, threadId: channelId, messageId: place.message.id,
        })));
      }
    });
});

it("#5444 /q autocomplete filters this speaker's suggestions without sending a message", async () => {
  const { adapter, commands } = setup();
  const respond = vi.fn(async () => {});
  adapter.suggestReplies = vi.fn(() => [{ name: "One", value: "a" }, { name: "Two", value: "b" }]);
  const { interaction } = slash("q", { isAutocomplete: () => true, options: { getFocused: () => "TW" }, respond });
  emit(adapter, interaction);
  expect(adapter.suggestReplies).toHaveBeenCalledWith(GUILD, "ops-channel", "u-1");
  expect(respond).toHaveBeenCalledWith([{ name: "Two", value: "b" }]);
  emit(adapter, { ...interaction, guildId: null });
  expect(respond).toHaveBeenLastCalledWith([]);
  expect(adapter.suggestReplies).toHaveBeenCalledTimes(1);
  expect(commands).toHaveLength(0);
});

it("#5444 /q carries the selected value and original Discord actor through slash ingress", async () => {
  const { adapter, commands } = setup();
  const { interaction, deferReply } = slash("q", {
    id: "event", user: { id: "human", username: "Pat", bot: false },
    options: { data: [{ name: "message", value: "selected" }] },
  });
  emit(adapter, interaction);
  await vi.waitFor(() => expect(commands).toHaveLength(1));
  expect(deferReply).toHaveBeenCalledWith({});
  expect(commands[0]).toMatchObject({ command: "q", channelId: "ops-channel", guildId: GUILD, userId: "human",
    options: { message: "selected" }, humanOrigin: { user_id: "human", ingress: "action", event_id: "event" } });
});
