import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { ChannelType, MessageType, PermissionFlagsBits as P, Status } from "discord.js";
import { afterEach, expect, it, vi } from "vitest";
import { DiscordAdapter } from "../src/channel/adapters/discord.js";
import { SubTopicDiscord } from "../src/sub-topic-discord.js";
import { FleetManager } from "../src/fleet-manager.js";
import { AdapterWorld } from "../src/adapter-world.js";

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const fn of cleanup.splice(0)) await fn();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

async function rig() {
  const dir = mkdtempSync(join(tmpdir(), "discord-child-"));
  vi.stubEnv("AGEND_HOME", dir);
  const file = join(dir, "links");
  const posts: any[] = [];
  let permits = ~0n;
  const perms = () => ({ has: (bits: bigint) => (bits & permits) === bits });
  const thread = {
    type: ChannelType.PublicThread, ownerId: "bot", guildId: "1", parentId: "2", id: "3",
    archived: false, locked: false, permissionsFor: perms,
    send: vi.fn(async (payload: any) => { posts.push(payload); return { id: String(posts.length + 2) }; }),
    setArchived: vi.fn(async (value: boolean) => { thread.archived = value; }),
  };
  const starter = {
    id: "3", channelId: "2", author: { id: "bot" }, content: "Plan", hasThread: false,
    startThread: vi.fn(async () => { starter.hasThread = true; return thread; }),
    edit: vi.fn(async () => {}),
  };
  const parent = {
    type: ChannelType.GuildText, guildId: "1", id: "2", permissionsFor: perms,
    messages: { fetch: async () => starter },
    guild: { members: { fetch: async ({ user }: any) => ({ id: user, user: { bot: user === "bot" }, isCommunicationDisabled: () => false }) } },
    send: vi.fn(async (payload: any) => { posts.push(payload); return starter; }),
  };
  let gateway: any;
  const access = { isAllowed: vi.fn(() => true) } as any;
  const adapter = new DiscordAdapter({
    id: "discord", guildId: "1", inboxDir: dir, accessManager: access, registerCommands: false, botToken: "test",
    clientFactory: () => {
      const client = Object.assign(new EventEmitter(), {
        user: { id: "bot", username: "bot", setActivity: vi.fn() },
        ws: { status: Status.Ready, shards: new Map() }, ready: false,
        channels: { fetch: async (id: string) => id === "2" ? parent : id === "3" ? thread : null },
        isReady() { return this.ready; },
        async login() { this.ready = true; this.emit("clientReady", this); return "test"; },
        destroy() { this.ready = false; },
      });
      return gateway = client;
    },
  });
  cleanup.push(async () => { await adapter.stop(); rmSync(dir, { recursive: true, force: true }); });
  await adapter.start();
  const send = (over: any = {}) => gateway.emit("messageCreate", {
    author: { id: "user", username: "Ann", bot: false }, channel: thread, channelId: "3", guildId: "1",
    id: "6", createdAt: new Date(), content: "Hello", attachments: [], embeds: [], system: false, type: MessageType.Default, ...over,
  });
  const route = { generation: "one", guild: "1", adapter: "discord", channel: "2", title: "Plan",
    url: "https://example.org/ui/chat/child", port: adapter.subTopicChannel(), current: () => true };
  const restart = () => new SubTopicDiscord(file, () => {});
  const bridge = restart();
  return { dir, file, thread, parent, starter, adapter, access, route, send, posts, bridge, restart, deny: (bit: bigint) => { permits &= ~bit; } };
}

it("runs the Discord adapter against a mock gateway, backfills once across races and restarts, and scopes every copy", async () => {
  const h = await rig();
  await Promise.all([h.bridge.link("child", h.route), h.bridge.link("child", h.route)]);
  const bridge = h.restart();
  await bridge.link("child", h.route);
  expect(h.posts.map(p => p.content)).toEqual(["Plan", "Plan\nhttps://example.org/ui/chat/child"]);
  expect(h.starter.startThread).toHaveBeenCalledExactlyOnceWith({ name: "Plan", autoArchiveDuration: 1440 });
  const delivered = vi.fn(async () => {});
  const work: unknown[] = [];
  h.adapter.on("message", msg => work.push(bridge.receive(msg, () => h.route, delivered)));
  h.send(); h.send(); h.send({ id: "7", webhookId: "hook" }); h.send({ id: "8", system: true });
  h.send({ id: "9", author: { id: "other", bot: true } });
  await Promise.all(work);
  expect(delivered).toHaveBeenCalledTimes(1);
  expect(delivered.mock.calls[0][0]).toBe("child");
  await bridge.echo("child", h.route, "web1", "Answer @everyone");
  await h.restart().echo("child", h.route, "web1", "Answer @everyone");
  expect(h.posts.map(p => p.content)).toEqual(["Plan", "Plan\nhttps://example.org/ui/chat/child", "Answer @everyone"]);
  for (const post of h.posts) expect(post).toMatchObject({ allowedMentions: { parse: [] }, enforceNonce: true });
  await bridge.close("child", h.route, "Plan\nArchived");
  expect(h.thread.archived).toBe(true);
  expect(h.starter.edit).toHaveBeenCalledOnce();
  await bridge.echo("child", h.route, "web2", "private");
  expect(h.posts).toHaveLength(4);
  await bridge.link("child", { ...h.route, reopened: "later" });
  expect(h.thread.archived).toBe(false);
  expect(h.parent.send).toHaveBeenCalledOnce();
});

it.each([P.ViewChannel, P.SendMessages, P.SendMessagesInThreads, P.ReadMessageHistory, P.CreatePublicThreads])(
  "sends no starter without effective permission %s", async bit => {
    const h = await rig();
    h.deny(bit);
    await h.bridge.link("child", h.route);
    expect(h.posts).toEqual([]);
    expect(h.bridge.isPaused("child")).toBe(true);
  });

it.each([{ parentId: "other" }, { ownerId: "other" }, { guildId: "other" }, { locked: true }, { archived: true }])(
  "stops on a changed thread %j", async change => {
    const h = await rig();
    await h.bridge.link("child", h.route);
    Object.assign(h.thread, change);
    await h.bridge.echo("child", h.route, "event", "private");
    expect(h.posts).toHaveLength(2);
    expect(h.bridge.isPaused("child")).toBe(true);
  });

it("never duplicates an uncertain starter after the nonce window or a corrupted ledger", async () => {
  const h = await rig();
  h.parent.send.mockRejectedValueOnce(Error("timeout"));
  await h.bridge.link("child", h.route);
  vi.spyOn(Date, "now").mockReturnValue(Date.now() + 300000);
  await h.restart().link("child", h.route);
  writeFileSync(h.file, "{");
  await h.restart().link("child", h.route);
  expect(h.parent.send).toHaveBeenCalledOnce();
});

it("Fleet backfill excludes opt-outs, archived children and private fleets, and bridges the real web reply sink", async () => {
  const h = await rig();
  const fm = new FleetManager(h.dir) as any;
  const channel = { type: "discord", mode: "topic", group_id: "1", access: { mode: "locked" } };
  const child = { parent: "dev", working_directory: h.dir, sub_topic: { state: "open", title: "Plan", started_at: "today" } };
  fm.fleetConfig = { channel, web: { echo_to_channel: false }, instances: {
    dev: { topic_id: "2", working_directory: h.dir }, child,
    hidden: { ...child, sub_topic: { ...child.sub_topic, discord: false } },
    old: { ...child, sub_topic: { ...child.sub_topic, state: "archived" } },
  } };
  expect(fm.discordParentConfig("dev")).toBe(channel);
  expect(fm.discordParent("dev")).toBeUndefined();
  fm.worlds.set("discord", new AdapterWorld("discord", h.adapter, h.access, channel as any));
  fm.backfillChildThreads();
  expect(fm.discordChildren).toBeUndefined();
  fm.fleetConfig.web.echo_to_channel = true;
  fm.fleetConfig.web.public_link = { hostname: "example.org" };
  fm.publicWebLink = { openSignin: () => ({ url: "https://example.org/entry?secret=omitted" }) };
  fm.backfillChildThreads();
  await vi.waitFor(() => expect(h.posts).toHaveLength(2));
  expect(h.posts.map(p => p.content)).toEqual(["Plan", "Plan\nhttps://example.org/ui/chat/child"]);
  const delivered = vi.spyOn(fm, "deliverHumanToInstance").mockResolvedValue(true);
  const work: unknown[] = [];
  h.adapter.on("message", msg => work.push(fm.handleInboundMessage(msg)));
  h.access.isAllowed.mockReturnValue(false);
  h.send();
  await Promise.all(work);
  expect(delivered).not.toHaveBeenCalled();
  h.access.isAllowed.mockReturnValue(true);
  h.send({ id: "7" });
  await Promise.all(work);
  expect(delivered).toHaveBeenCalledOnce();
  expect(delivered.mock.calls[0][2]).toMatchObject({ platform: "discord", platform_message_id: "7" });
  expect(await delivered.mock.calls[0][4].beforeInput()).toBe(true);
  h.access.isAllowed.mockReturnValue(false);
  expect(await delivered.mock.calls[0][4].beforeInput()).toBe(false);
  fm.emitSseEvent("message", { instance: "child", role: "user", sender: "Person", text: "From web", retryOwner: "admin", messageId: "w1" });
  fm.instanceIpcClients.set("child", { send: () => true });
  await fm.handleOutboundFromInstance("child", { type: "fleet_outbound", tool: "reply", args: { text: "Final" }, requestId: 1 });
  await vi.waitFor(() => expect(h.posts).toHaveLength(4));
  expect(h.posts[2].content).toContain("From web");
  expect(h.posts[3].content).toBe("Final");
  expect(fm.webChatHistory.list("child").map((row: any) => row.text)).toEqual(["Hello", "From web", "Final"]);
  child.sub_topic.state = "archived";
  Object.assign(child.sub_topic, { archived_by: "idle" });
  fm.syncChild("child");
  await vi.waitFor(() => expect(h.thread.archived).toBe(true));
  expect(h.posts.at(-1).content).toMatch(/24/);
});

it("rejects wrong bot, wrong guild and revoked parent rights", async () => {
  const h = await rig();
  await h.bridge.link("child", h.route);
  const deliver = vi.fn(async () => {});
  let msg: any;
  h.adapter.on("message", input => { msg = input; });
  h.send();
  expect(msg.discordThreadText).toBe(true);
  await h.bridge.receive({ ...msg, adapterId: "other" }, () => h.route, deliver);
  await h.bridge.receive({ ...msg, chatId: "other" }, () => h.route, deliver);
  expect(deliver).not.toHaveBeenCalled();
  h.deny(P.SendMessages);
  await h.bridge.receive(msg, () => h.route, deliver);
  expect(deliver).not.toHaveBeenCalled();
});

it("rechecks the live route across awaits, suppresses old posts and reuses the starter after uncertain thread creation", async () => {
  const h = await rig();
  h.starter.startThread.mockImplementationOnce(async () => {
    h.starter.hasThread = true;
    throw Error("timeout");
  });
  await h.bridge.link("child", h.route);
  expect(h.posts).toHaveLength(1);
  const second = h.restart();
  await second.link("child", h.route);
  expect(h.posts).toHaveLength(2);
  expect(h.parent.send).toHaveBeenCalledOnce();
  expect(h.starter.startThread).toHaveBeenCalledOnce();
  const deliver = vi.fn(async () => {});
  let active = true;
  h.route.current = () => active;
  const rows: any[] = [];
  h.adapter.on("message", msg => rows.push(msg));
  h.send({ id: "4" });
  h.send({ id: "9" });
  await second.receive(rows[0], () => h.route, deliver);
  const read = h.parent.guild.members.fetch;
  h.parent.guild.members.fetch = async arg => {
    if (arg.user === "user") active = false;
    return read(arg);
  };
  await second.receive(rows[1], () => h.route, deliver);
  expect(active).toBe(false);
  expect(deliver).not.toHaveBeenCalled();
});
