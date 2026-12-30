import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { type Client, ChannelType, MessageFlags, MessageType, PermissionFlagsBits as P, Status } from "discord.js";
import { afterEach, expect, it, vi } from "vitest";
import { DiscordAdapter } from "../src/channel/adapters/discord.js";
import { SubTopicDiscord } from "../src/sub-topic-discord.js";
import { FleetManager } from "../src/fleet-manager.js";
import { DeliveryOutbox } from "../src/delivery-outbox.js";
import { agentEndpointOps, dispatchAgentOperation, toolForAgentOp, ToolNotPermittedError } from "../src/agent-endpoint.js";
import { nativeHumanOrigin } from "../src/human-delivery-receipts.js";
import { AdapterWorld } from "../src/adapter-world.js";
import { t } from "../src/locale.js";

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const fn of cleanup.splice(0)) await fn();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

async function rig(adapterId = "discord") {
  const dir = mkdtempSync(join(tmpdir(), "discord-child-"));
  vi.stubEnv("AGEND_HOME", dir);
  const file = join(dir, "links");
  const posts: any[] = [];
  let permits = ~0n;
  const userPermits = { parent: ~0n, thread: ~0n };
  const perms = (scope: keyof typeof userPermits) => (member: { id: string }) => ({
    has: (bits: bigint) => (bits & permits & (member.id === "user" ? userPermits[scope] : ~0n)) === bits,
  });
  const thread = {
    type: ChannelType.PublicThread, ownerId: "bot", guildId: "1", parentId: "2", id: "3",
    archived: false, locked: false, permissionsFor: perms("thread"),
    send: vi.fn(async (payload: any) => { posts.push(payload); return { id: String(posts.length + 2) }; }),
    setArchived: vi.fn(async (value: boolean) => { thread.archived = value; }),
  };
  const starter = {
    id: "3", channelId: "2", author: { id: "bot" }, content: "Plan", hasThread: false,
    startThread: vi.fn(async () => { starter.hasThread = true; return thread; }),
    edit: vi.fn(async () => {}),
  };
  const parent = {
    type: ChannelType.GuildText, guildId: "1", id: "2", permissionsFor: perms("parent"),
    messages: { fetch: async () => starter },
    guild: { members: { fetch: async ({ user }: any) => ({ id: user, user: { bot: user === "bot" }, isCommunicationDisabled: () => false }) } },
    send: vi.fn(async (payload: any) => { posts.push(payload); return starter; }),
  };
  class MockGateway extends EventEmitter {
    user = { id: "bot", username: "bot", setActivity: vi.fn() };
    ws = { status: Status.Ready, shards: new Map() };
    channels = { fetch: async (id: string) => id === "2" ? parent : id === "3" ? thread : null };
    ready = false;
    isReady() { return this.ready; }
    async login() { this.ready = true; this.emit("clientReady", this); return "test"; }
    destroy() { this.ready = false; }
  }
  const gateway = new MockGateway();
  const access = { isAllowed: vi.fn(() => true) } as any;
  const adapter = new DiscordAdapter({
    id: adapterId, guildId: "1", inboxDir: dir, accessManager: access, registerCommands: false, botToken: "test",
    clientFactory: () => gateway as unknown as Client,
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
  return { gateway, userPermits, dir, file, thread, parent, starter, adapter, access, route, send, posts, bridge, restart, deny: (bit: bigint) => { permits &= ~bit; } };
}

it("runs the Discord adapter against a mock gateway, backfills once across races and restarts, and scopes every copy", async () => {
  const h = await rig();
  await Promise.all([h.bridge.link("child", h.route), h.bridge.link("child", h.route)]);
  const bridge = h.restart();
  await bridge.link("child", h.route);
  expect(h.posts.map(p => p.content)).toEqual(["Plan", "Plan\nhttps://example.org/ui/chat/child"]);
  expect(h.starter.startThread).toHaveBeenCalledExactlyOnceWith({ name: "Plan", autoArchiveDuration: 1440 });
  const delivered = vi.fn<Parameters<SubTopicDiscord["receive"]>[2]>(async () => {});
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

async function fleetRig() {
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
  return { h, fm, child };
}

it.each([
  ["parent", P.SendMessages], ["parent", P.ViewChannel], ["parent", P.ReadMessageHistory],
  ["thread", P.ViewChannel], ["thread", P.SendMessagesInThreads], ["thread", P.ReadMessageHistory],
] as const)("refuses a Fleet-allowed person missing %s permission %s while the bot retains access", async (scope, bit) => {
  const { h, fm } = await fleetRig();
  fm.fleetConfig.web.echo_to_channel = true;
  await fm.childThreads().link("child", fm.childRoute("child"));
  const delivered = vi.spyOn(fm as FleetManager, "deliverHumanToInstance").mockResolvedValue(true);
  const work: Promise<void>[] = [];
  h.adapter.on("message", msg => work.push(fm.handleInboundMessage(msg)));
  h.userPermits[scope] &= ~bit;
  h.send();
  await Promise.all(work);
  expect(work).toHaveLength(1);
  expect(delivered).not.toHaveBeenCalled();
  h.userPermits[scope] |= bit;
  h.send({ id: "7" });
  await Promise.all(work);
  expect(delivered).toHaveBeenCalledOnce();
  h.userPermits[scope] &= ~bit;
  expect(await delivered.mock.calls[0][4]?.beforeInput?.()).toBe(false);
});

it.each([
  ["quick tunnel", undefined, "https://quick.example.org/sign-in"],
  ["HTTP", "example.org", "http://example.org/sign-in"],
  ["different host", "example.org", "https://other.example.org/sign-in"],
  ["inactive", "example.org", undefined],
])("posts only the title for a %s sign-in origin", async (_, hostname, url) => {
  const { h, fm } = await fleetRig();
  fm.fleetConfig.web = { echo_to_channel: true, public_link: { hostname } };
  fm.publicWebLink = { openSignin: () => url && ({ url }) };
  await fm.childThreads().link("child", fm.childRoute("child"));
  expect(h.posts.map(p => p.content)).toEqual(["Plan", "Plan"]);
});

it.each(["archive", "detach"])("consumes stale thread text after %s without ordinary routing", async change => {
  const { h, fm, child } = await fleetRig();
  fm.fleetConfig.web.echo_to_channel = true;
  await fm.childThreads().link("child", fm.childRoute("child"));
  if (change === "archive") {
    child.sub_topic.state = "archived";
    await fm.childThreads().close("child", fm.childRoute("child", "archived"), "Archived");
    expect(h.thread.archived).toBe(true);
  } else delete fm.fleetConfig.instances.dev.topic_id;
  const fallback = vi.spyOn(fm, "handleInboundMessageCore").mockResolvedValue(undefined);
  const delivered = vi.spyOn(fm as FleetManager, "deliverHumanToInstance").mockResolvedValue(true);
  const work: Promise<void>[] = [];
  h.adapter.on("message", msg => work.push(fm.handleInboundMessage(msg)));
  h.send({ id: "10" });
  await Promise.all(work);
  expect(work).toHaveLength(1);
  expect(fallback).not.toHaveBeenCalled();
  expect(delivered).not.toHaveBeenCalled();
});

it.each(["updateTrial", "updateTrialLeaving"])("defers Discord backfill during %s", async phase => {
  const { h, fm } = await fleetRig();
  fm.fleetConfig.web.echo_to_channel = true;
  fm[phase] = phase === "updateTrial" ? { attemptId: "trial" } : true;
  fm.backfillChildThreads();
  expect(fm.childRoute("child")).toBeUndefined();
  expect(fm.discordChildren).toBeUndefined();
  fm[phase] = phase === "updateTrial" ? null : false;
  fm.backfillChildThreads();
  await vi.waitFor(() => expect(h.posts).toHaveLength(2));
  expect(h.parent.send).toHaveBeenCalledOnce();
});

it("Fleet backfill excludes opt-outs, archived children and private fleets, and bridges the real web reply sink", async () => {
  const { h, fm, child } = await fleetRig();
  fm.backfillChildThreads();
  expect(fm.discordChildren).toBeUndefined();
  fm.fleetConfig.web.echo_to_channel = true;
  fm.fleetConfig.web.public_link = { hostname: "example.org" };
  fm.publicWebLink = { openSignin: () => ({ url: "https://example.org/entry?secret=omitted" }) };
  fm.backfillChildThreads();
  await vi.waitFor(() => expect(h.posts).toHaveLength(2));
  expect(h.posts.map(p => p.content)).toEqual(["Plan", "Plan\nhttps://example.org/ui/chat/child"]);
  const delivered = vi.spyOn(fm as FleetManager, "deliverHumanToInstance").mockResolvedValue(true);
  const work: unknown[] = [];
  h.adapter.on("message", msg => work.push(fm.handleInboundMessage(msg)));
  h.access.isAllowed.mockReturnValue(false);
  h.send();
  await Promise.all(work);
  expect(delivered).not.toHaveBeenCalled();
  h.access.isAllowed.mockReturnValue(true);
  const longMessage = "x".repeat(2001);
  h.send({ id: "7", content: longMessage });
  await Promise.all(work);
  expect(delivered).toHaveBeenCalledOnce();
  expect(delivered.mock.calls[0][2]).toMatchObject({ platform: "discord", platform_message_id: "7" });
  expect(await delivered.mock.calls[0][4]?.beforeInput?.()).toBe(true);
  h.access.isAllowed.mockReturnValue(false);
  expect(await delivered.mock.calls[0][4]?.beforeInput?.()).toBe(false);
  fm.emitSseEvent("message", { instance: "child", role: "user", sender: "Person", text: "From web", retryOwner: "admin", messageId: "w1" });
  fm.instanceIpcClients.set("child", { send: () => true });
  await fm.handleOutboundFromInstance("child", { type: "fleet_outbound", tool: "reply", args: { text: "Final" }, requestId: 1 });
  await vi.waitFor(() => expect(h.posts).toHaveLength(4));
  expect(h.posts[2].content).toContain("From web");
  expect(h.posts[3].content).toBe("Final");
  expect(fm.webChatHistory.list("child").map((row: any) => row.text)).toEqual([longMessage, "From web", "Final"]);
  child.sub_topic.state = "archived";
  Object.assign(child.sub_topic, { archived_by: "idle" });
  fm.syncChild("child");
  await vi.waitFor(() => expect(h.thread.archived).toBe(true));
  expect(h.posts.at(-1).content).toMatch(/7 days|7 天/);
});

it("echoes only the text of button and plain replies in order after a backfilled thread receives a message", async () => {
  const { h, fm } = await fleetRig();
  cleanup.unshift(async () => { fm.replyButtonsCtl?.stop(); fm.replyButtonsStore?.close(); });
  fm.fleetConfig.web.echo_to_channel = true;
  fm.backfillChildThreads();
  await vi.waitFor(() => expect(h.posts).toHaveLength(2));
  const delivered = vi.spyOn(fm as FleetManager, "deliverHumanToInstance").mockResolvedValue(true);
  const work: Promise<void>[] = [];
  h.adapter.on("message", msg => work.push(fm.handleInboundMessage(msg)));
  h.send({ content: "Hi" });
  await Promise.all(work);
  expect(delivered).toHaveBeenCalledOnce();

  fm.instanceIpcClients.set("child", { send: () => true });
  const labels = ["One", "Two", "Three", "Four"];
  const buttons = labels.map(label => ({ label, value: "web-only-" + label }));
  const reply = (id: number, text: string, choices = true) => fm.handleOutboundFromInstance("child", {
    type: "fleet_outbound", tool: "reply", adapterId: "discord", fleetRequestId: "tool_" + id,
    args: { text, ...(choices ? { buttons } : {}) },
  });
  await reply(1, "Choose @everyone");
  await reply(2, "Another choice");
  await reply(3, "Plain reply", false);
  await vi.waitFor(() => expect(h.posts.at(-1)?.content).toBe("Plain reply"));

  const rows = fm.webChatHistory.list("child");
  expect(rows.map((row: { text: string }) => row.text)).toEqual(["Hi", "Choose @everyone", "Another choice", "Plain reply"]);
  expect(rows[1].buttons).toMatchObject({ labels, state: "open" });
  expect(rows[2].buttons).toMatchObject({ labels, state: "open" });
  expect(h.parent.send).toHaveBeenCalledOnce();
  const copies = h.posts.slice(2);
  expect(copies.map(p => p.content)).toEqual(["Choose @everyone", "Another choice", "Plain reply"]);
  for (const copy of copies) {
    expect(copy.allowedMentions).toEqual({ parse: [] });
    expect(copy.components).toBeUndefined();
    expect(JSON.stringify(copy)).not.toContain("web-only-");
  }
});

it("keeps the local reply and privacy checks when a child message has buttons", async () => {
  const { fm } = await fleetRig();
  fm.fleetConfig.web.echo_to_channel = true;
  await fm.childThreads().link("child", fm.childRoute("child"));
  const echo = vi.spyOn(fm.childThreads(), "echo").mockResolvedValue(undefined);
  const message = { instance: "child", role: "agent", sender: "child", text: "Question",
    buttons: { id: "a".repeat(32), state: "open", labels: ["Yes", "No"] } };
  fm.emitSseEvent("message", message, false);
  fm.emitSseEvent("message", { ...message, channel: true }, true);
  fm.emitSseEvent("message", { ...message, cards: [{}] }, true);
  fm.emitSseEvent("message", { ...message, secretRequest: {} }, true);
  fm.emitSseEvent("message", { ...message, character: "scene" }, true);
  fm.fleetConfig.web.echo_to_channel = false;
  fm.emitSseEvent("message", message, true);
  expect(echo).not.toHaveBeenCalled();
  fm.fleetConfig.web.echo_to_channel = true;
  fm.emitSseEvent("message", message, true);
  expect(echo).toHaveBeenCalledOnce();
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

async function slashRig() {
  const { fm, h } = await fleetRig();
  const config = fm.fleetConfig;
  config.web.echo_to_channel = true;
  config.channel.access.allowed_users = ["user"];
  config.instances = { dev: config.instances.dev };
  fm.adapters.set("discord", h.adapter);
  fm.routing.rebuild(config);
  const ctl = fm.subTopics();
  const create = vi.fn(async (args: any, sub: any) => {
    const error = sub.admit();
    if (error) return { error };
    config.instances[sub.name] = { working_directory: args.directory, parent: sub.parent, sub_topic: sub.record };
    return { name: sub.name };
  });
  const tell = vi.fn(async () => true);
  Object.assign(ctl.host, { create, tell, chatLine: vi.fn(), history: () => [], save: vi.fn() });
  const dispatch = vi.fn((data: any) => fm.dispatchSlash(data, "discord", h.adapter));
  h.adapter.on("slash_command", dispatch);
  async function issue(over = {}) {
    const editReply = vi.fn(async (_body: any) => ({ id: "reply" }));
    const deferReply = vi.fn(async () => {});
    const count = dispatch.mock.calls.length;
    h.gateway.emit("interactionCreate", {
      id: "event", isButton: () => false, isStringSelectMenu: () => false, isChatInputCommand: () => true,
      commandName: "subtopic", channelId: "2", channel: h.parent, guildId: "1", createdTimestamp: Date.now(),
      user: { id: "user", username: "Ann", bot: false }, deferReply, editReply,
      options: { data: [{ name: "title", value: "Plan" }, { name: "brief", value: "Private instructions" }] }, ...over,
    });
    await vi.waitFor(() => expect(dispatch).toHaveBeenCalledTimes(count + 1));
    await dispatch.mock.results[count]!.value;
    expect(deferReply).toHaveBeenCalledWith({ flags: MessageFlags.Ephemeral });
    expect(editReply).toHaveBeenCalledOnce();
    return editReply.mock.calls[0]![0].content;
  }
  return { fm, h, ctl, config, issue, create, tell, dispatch };
}

it("starts through the real Discord slash and controller paths, with one title-only thread", async () => {
  const { h, issue, create, tell } = await slashRig();
  expect(await issue()).toBe(t("subtopic.created"));
  expect(create).toHaveBeenCalledOnce();
  expect(create.mock.calls[0]![1]).toMatchObject({ parent: "dev", record: { title: "Plan", started_by: "Ann" } });
  expect(tell).toHaveBeenCalledWith(expect.any(String), expect.stringContaining("Private instructions"));
  expect(h.starter.startThread).toHaveBeenCalledOnce();
  expect(h.posts.map(p => p.content)).toEqual(["Plan", "Plan"]);
});

it("keeps the web child when thread permission is missing", async () => {
  const { h, issue, create } = await slashRig();
  h.deny(P.CreatePublicThreads);
  expect(await issue()).toBe(t("subtopic.web_only"));
  expect(create).toHaveBeenCalledOnce();
  expect(h.starter.startThread).not.toHaveBeenCalled();
});

it("rejects bots, non-admins, fabricated origins, non-text rooms and stale bindings", async () => {
  const { h, fm, ctl, issue, config, dispatch } = await slashRig();
  const start = vi.spyOn(ctl, "start");
  expect(await issue({ user: { id: "user", bot: true } })).toBe(t("admin.required"));
  expect(await issue({ user: { id: "other", bot: false } })).toBe(t("admin.required"));
  expect(await issue({ channel: h.thread })).toBe(t("subtopic.channel"));
  const data = dispatch.mock.calls[2]![0];
  const respond = vi.fn();
  await fm.dispatchSlash({ ...data, guildText: true, humanOrigin: { ...data.humanOrigin }, respond }, "discord", h.adapter);
  expect(respond).toHaveBeenCalledWith(t("admin.required"));
  await fm.dispatchSlash({ ...data, guildText: true, userId: "user", humanOrigin: dispatch.mock.calls[1]![0].humanOrigin, respond }, "discord", h.adapter);
  expect(respond).toHaveBeenLastCalledWith(t("admin.required"));
  config.web.echo_to_channel = false;
  expect(await issue()).toBe(t("subtopic.sharing_off"));
  config.web.echo_to_channel = true;
  config.instances.dev.topic_id = "other";
  expect(await issue()).toBe(t("subtopic.channel"));
  expect(start).not.toHaveBeenCalled();
});

it("refuses an admin of another Discord adapter in the same guild, including a rebind at commit", async () => {
  const second = await rig("second");
  const { fm, h, config, issue, ctl, dispatch, create, tell } = await slashRig();
  const channel = { ...config.channel, id: "second", access: { mode: "locked", allowed_users: ["other"] } };
  config.channels = [config.channel, channel];
  fm.adapters.set("second", second.adapter);
  fm.worlds.set("second", new AdapterWorld("second", second.adapter, second.access, channel));
  config.instances.dev.channel_id = "second";
  expect(fm.discordParent("dev").adapter).toBe(second.adapter);
  expect(fm.isFleetAdmin("user", "discord")).toBe(true);
  expect(fm.isFleetAdmin("user", "second")).toBe(false);
  const start = vi.spyOn(ctl, "start");
  expect(await issue()).toBe(t("slash.other_bot"));

  // The dispatcher already refused. Exercise the handler's own check with the same native interaction.
  const respond = vi.fn();
  await fm.handleSubTopicSlash({ ...dispatch.mock.calls[0]![0], respond }, "discord", h.adapter);
  expect(respond).toHaveBeenCalledWith(t("subtopic.channel"));
  expect(start).not.toHaveBeenCalled();
  expect(create).not.toHaveBeenCalled();

  config.instances.dev.channel_id = "discord";
  const original = create.getMockImplementation()!;
  create.mockImplementationOnce((args, sub) => {
    config.instances.dev.channel_id = "second";
    return original(args, sub);
  });
  expect(await issue()).toBe(t("subtopic.unconfirmed"));
  expect(create).toHaveBeenCalledOnce();
  expect(Object.keys(config.instances)).toEqual(["dev"]);
  expect(tell).not.toHaveBeenCalled();
  expect(h.posts).toEqual([]);
  expect(second.posts).toEqual([]);
});

it.each(["admin", "channel", "adapter"])("rechecks the %s at create commit", async what => {
  const { config, create, fm, h, issue, tell } = await slashRig();
  const original = create.getMockImplementation()!;
  create.mockImplementationOnce((args, sub) => {
    if (what === "admin") config.channel.access.allowed_users = [];
    if (what === "channel") config.instances.dev.topic_id = "other";
    if (what === "adapter") fm.adapters.delete("discord");
    return original(args, sub);
  });
  expect(await issue()).toBe(t("subtopic.unconfirmed"));
  expect(create).toHaveBeenCalledOnce();
  expect(tell).not.toHaveBeenCalled();
  expect(h.posts).toEqual([]);
});

it("returns localized title, depth and cap refusals without creating a child", async () => {
  const { create, config, issue } = await slashRig();
  expect(await issue({ options: { data: [] } })).toBe(t("subtopic.title"));
  config.instances.dev.parent = "another";
  expect(await issue()).toBe(t("subtopic.channel"));
  delete config.instances.dev.parent;
  for (let n = 1; n <= 6; n++) config.instances["dev-sub" + n] = { parent: "dev",
    sub_topic: { title: "Plan", started_at: "today", state: "open", folder: "folder" } };
  expect(await issue()).toBe(t("subtopic.limit"));
  for (let n = 1; n <= 30; n++) config.instances["dev-sub" + n] = { parent: "other" + n,
    sub_topic: { title: "Plan", started_at: "today", state: "open", folder: "folder" } };
  expect(await issue()).toBe(t("subtopic.limit"));
  expect(create).not.toHaveBeenCalled();
});

async function roomRig() {
  const rig = await slashRig();
  const { fm, h, config } = rig;
  const room = { adapterId: "discord", channelId: "2", instanceName: "room", createdAt: "registration",
    restrictedMode: true, webEcho: true };
  config.instances = {};
  fm.routing.rebuild(config);
  fm.classicChannels = {
    getAll: () => [room], getBackendByInstance: () => "codex", getModel: () => "room-model",
    // Only the parent is a registered Classic room. Its child uses the thread bridge.
    getChannelIdByInstance: (name: string) => name === room.instanceName ? room.channelId : undefined,
    getAdapterIdByInstance: (name: string) => name === room.instanceName ? room.adapterId : undefined,
    isClassicChannel: (id: string, adapter: string) => id === room.channelId && adapter === room.adapterId,
    getInstanceByChannel: () => room.instanceName, isAdmin: () => true,
  };
  mkdirSync(join(h.dir, "workspaces", "room"), { recursive: true });
  return { ...rig, room };
}

it("requires Fleet admin on the owning guild even for a ClassicBot admin", async () => {
  const { issue, create, room, h, ctl } = await roomRig();
  expect(await issue({ user: { id: "other", bot: false } })).toBe(t("admin.required"));
  await issue({ guildId: "elsewhere" });
  room.webEcho = false;
  expect(await issue()).toBe(t("subtopic.sharing_off"));
  h.parent.guildId = "elsewhere";
  expect(await ctl.start({ parent: "room", title: "Web", startedBy: "Admin", discord: false })).toHaveProperty("error");
  expect(create).not.toHaveBeenCalled();
});

it("pins a room thread to its registration and follows the live contact mode", async () => {
  const { fm, issue, create, room, ctl, h } = await roomRig();
  expect(await issue()).toBe(t("subtopic.created"));
  const sub = create.mock.calls[0]![1];
  expect(sub.inherited).toMatchObject({ model: "room-model", backend: "codex", channel_id: "discord" });
  const route = fm.childRoute(sub.name);
  expect(route.current()).toBe(true);
  expect(h.starter.startThread).toHaveBeenCalledOnce();
  expect(fm.classicContactRestricted(sub.name)).toBe(true);
  // M-5914: the live room's mode, for the MCP tools and agend-agent alike.
  expect(fm.agentRoomHold(sub.name)).toBe("restricted");
  const refused = fm.checkToolPermission("ipc-outbound", sub.name, "create_schedule");
  expect(refused.message).toContain("restricted");
  await expect(dispatchAgentOperation(fm, sub.name, "schedule-create", {})).rejects.toThrow(refused.message);
  room.restrictedMode = false;
  expect(fm.agentRoomHold(sub.name)).toBeNull();
  expect(fm.classicContactRestricted(sub.name)).toBe(false);
  room.createdAt = "replacement";
  expect(fm.classicContactRestricted(sub.name)).toBe(true);
  expect(route.current()).toBe(false);
  expect(fm.childRoute(sub.name)).toBeUndefined();
  expect(ctl.close(sub.name)).toHaveProperty("error");
  expect(fm.configureClassicRestriction.bind(fm, sub.name, {})).toThrow();
});

it("refuses a room registration replaced between Discord admission and save", async () => {
  const { issue, create, room, tell } = await roomRig();
  create.mockImplementationOnce(async (_args: any, sub: any) => {
    room.createdAt = "replacement";
    return { error: sub.admit() };
  });
  expect(await issue()).toBe(t("subtopic.unconfirmed"));
  expect(create).toHaveBeenCalledOnce();
  expect(tell).not.toHaveBeenCalled();
});

it("checks live room and thread permissions again at input and never follows an old thread", async () => {
  const { fm, h, issue, room, create } = await roomRig();
  expect(await issue()).toBe(t("subtopic.created"));
  const child = create.mock.calls[0]![1].name;
  const rows: any[] = [];
  h.adapter.on("message", message => rows.push(message));
  const deliver = vi.spyOn(fm as FleetManager, "deliverHumanToInstance").mockResolvedValue(false);
  h.userPermits.thread &= ~P.SendMessagesInThreads;
  h.send();
  await fm.receiveChildText(rows[0]);
  expect(deliver).not.toHaveBeenCalled();
  h.userPermits.thread |= P.SendMessagesInThreads;
  h.send({ id: "7" });
  await fm.receiveChildText(rows[1]);
  expect(deliver).toHaveBeenCalledOnce();
  expect(deliver.mock.calls[0]![0]).toBe(child);
  const controls = deliver.mock.calls[0]![4] as any;
  expect(await controls.beforeInput()).toBe(true);
  h.userPermits.parent &= ~P.ViewChannel;
  expect(await controls.beforeInput()).toBe(false);
  h.userPermits.parent |= P.ViewChannel;
  room.channelId = "8";
  expect(controls.stillCurrent()).toBe(false);
  h.send({ id: "8" });
  await fm.receiveChildText(rows[2]);
  expect(deliver).toHaveBeenCalledOnce();
});

it("keeps the native thread requester and checks the exact binding on scoped contact recovery", async () => {
  const { fm, h, issue, room, create } = await roomRig();
  expect(await issue()).toBe(t("subtopic.created"));
  const child = create.mock.calls[0]![1].name;
  const rows: any[] = [];
  h.adapter.on("message", message => rows.push(message));
  h.send();
  const box = new DeliveryOutbox(join(h.dir, "child.db"), "boot", { requestContextDispatchVersion: 1 });
  try {
    box.activateRequestContextBarrier();
    Object.assign(fm, { deliveryOutbox: box, managerBootId: "boot", ensureDeliveryOutbox: () => {} });
    const admit = fm.makeRequestContextHumanAdmission();
    const receipt = admit(child, { type: "fleet_inbound", meta: { chat_id: "1", thread_id: "3" } }, rows[0].humanOrigin, "Hello");
    const root = box.requestContextHumans.read(receipt.receipt_id)!.context;
    expect(root.ingress).toBe("restricted-room");
    expect(root.initiatingActor).toMatchObject({ platform: "discord", userId: "user" });
    expect(fm.requestContextNativeAdmissionCurrent(root)).toBe(true);
    room.restrictedMode = false;
    expect(fm.requestContextSourceRoomRestricted(root)).toBe(false);
    room.createdAt = "replacement";
    expect(fm.requestContextNativeAdmissionCurrent(root)).toBe(false);
  } finally { box.close(); }
});

it.each(["removed", "replaced"])("isolates a %s room's retained child from Fleet contact views and future owners", async change => {
  const { fm, issue, room, create, config } = await roomRig();
  expect(await issue()).toBe(t("subtopic.created"));
  const child = create.mock.calls[0]![1].name;
  config.instances.worker = { working_directory: fm.dataDir };
  const box = fm.contactService().host.store;
  box.inheritOrigin("worker", { kind: "unknown", people: [], receiptIds: [], chain: ["worker"] });
  const old = fm.contactGeneration(child);
  const current = fm.contactGeneration("worker");
  expect(fm.contactState().retained_origins).toContainEqual(expect.objectContaining({ target: "worker" }));
  if (change === "removed") fm.classicChannels.getAll = () => [];
  else room.createdAt = "replacement";

  expect(fm.contactState().retained_origins).toContainEqual(expect.objectContaining({ target: "worker" }));
  expect(fm.contactSnapshotGeneration(child)).not.toBe(old);
  expect(() => fm.contactService().host.generation(child)).toThrow("Room unavailable");
  const receipt = vi.spyOn(fm, "humanReceiptPayload");
  expect(await fm.deliverHumanToInstance(child, { type: "fleet_inbound" }, undefined, "Hello")).toBe(false);
  expect(receipt).not.toHaveBeenCalled();
  expect(fm.contactGeneration("worker")).toBe(current);
  // M-5914: the MCP tools and agend-agent give the same answer, for every command, though the child may still be running.
  for (const op of agentEndpointOps) {
    expect(fm.checkToolPermission("ipc-outbound", child, toolForAgentOp(op)!), op).toEqual({ allowed: false, message: "Room unavailable" });
    const call = dispatchAgentOperation(fm, child, op, {});
    await expect(call, op).rejects.toBeInstanceOf(ToolNotPermittedError);
    await expect(call, op).rejects.toThrow("Room unavailable");
  }
  expect(await fm.deliverToInstance(child, { type: "fleet_inbound" })).toBe(false);

  const beforeStart = vi.fn();
  fm.requestContextFactoryOwner = { current: () => true, beforeStart };
  const work = new Map([[child, { incarnation: old }], ["worker", { incarnation: current }]]);
  if (change === "replaced") work.set("room", { incarnation: fm.contactGeneration("room") });
  vi.spyOn(fm.deliveryOutbox, "requestContextWork", "get").mockReturnValue({ read: (name: string) => work.get(name) });
  await fm.prepareRequestContextFutureOwners();
  expect(beforeStart).toHaveBeenCalledWith("worker", expect.anything());
  expect(beforeStart).not.toHaveBeenCalledWith(child, expect.anything());
  expect(fm.requestContextOwnersReady()).toBe(true);
  work.set("worker", { incarnation: "stale" });
  expect(fm.requestContextOwnersReady()).toBe(false);
});

async function roomOutput() {
  const { fm, h, issue, create } = await roomRig();
  expect(await issue()).toBe(t("subtopic.created"));
  const child = create.mock.calls[0]![1].name;
  const frames: any[] = [];
  fm.instanceIpcClients.set(child, { send: (frame: any) => { frames.push(frame); return true; } });
  const direct = vi.spyOn(h.adapter, "sendText").mockResolvedValue({ chatId: "1", messageId: "90" });
  const react = vi.spyOn(h.adapter, "react").mockResolvedValue(undefined);
  const edit = vi.spyOn(h.adapter, "editMessage").mockResolvedValue(undefined);
  const ipc = async (tool: string, args: Record<string, unknown>) => {
    const requestId = frames.length + 1;
    await fm.handleOutboundFromInstance(child, { type: "fleet_outbound", requestId, tool, args });
    return vi.waitUntil(() => frames.find(frame => frame.requestId === requestId));
  };
  return { fm, h, child, ipc, direct, react, edit };
}

it("refuses direct room child reactions, edits and restricted files through IPC and the agent endpoint", async () => {
  const { fm, h, child, ipc, direct, react, edit } = await roomOutput();
  const count = h.posts.length;
  const refusal = { error: "Room sub-topics support text replies only" };
  for (const [tool, op, args] of [
    ["react", "react", { message_id: "6", emoji: "👍" }],
    ["edit_message", "edit", { message_id: "6", text: "edited" }],
    ["reply", "reply", { text: "attachment", files: [join(h.dir, "fixture.txt")] }],
  ] as const) {
    expect(await ipc(tool, { ...args })).toMatchObject(refusal);
    expect(await dispatchAgentOperation(fm, child, op, { ...args })).toMatchObject(refusal);
  }
  vi.spyOn(fm, "captureWebOnlyReply").mockReturnValue(undefined);
  expect(await dispatchAgentOperation(fm, child, "reply", { text: "no sink" })).toMatchObject(refusal);
  expect(direct).not.toHaveBeenCalled();
  expect(react).not.toHaveBeenCalled();
  expect(edit).not.toHaveBeenCalled();
  expect(h.posts).toHaveLength(count);
  expect(fm.webChatHistory.list(child)).toHaveLength(0);
});

it("routes an owned Discord room child reply through web history and exactly one thread echo", async () => {
  const { fm, h, child, ipc, direct } = await roomOutput();
  const count = h.posts.length;
  const target = { adapterId: "discord", chatId: "1", threadId: "3" };
  const replyRoute = { target, current: () => true };
  fm.requestContextPolicy = { assert: vi.fn() };
  vi.spyOn(fm, "requestContextCallOf").mockReturnValue({ replyRoute, current: () => true });
  const response = await ipc("reply", { text: "Thread answer" });
  expect(response.error).toBeUndefined();
  expect(fm.requestContextPolicy.assert).toHaveBeenCalledWith(expect.objectContaining({ replyRoute }));
  await vi.waitFor(() => expect(h.posts).toHaveLength(count + 1));
  expect(h.thread.send).toHaveBeenLastCalledWith(expect.objectContaining({ content: "Thread answer" }));
  expect(fm.webChatHistory.list(child).map((row: any) => row.text)).toEqual(["Thread answer"]);
  expect(direct).not.toHaveBeenCalled();
});

it("blocks an open room child's system delivery before dispatch and again at the input boundary", async () => {
  const { fm, issue, room, create } = await roomRig();
  expect(await issue()).toBe(t("subtopic.created"));
  const child = create.mock.calls[0]![1].name;
  const send = vi.spyOn(fm, "sendWhenConnected").mockResolvedValue(true);
  const deliver = () => fm.deliverToInstance(child, { type: "fleet_inbound", content: "Conclusion", meta: {} },
    { subTopicSystem: true, waitForIdle: false });
  expect(await deliver()).toBe(true);
  send.mockImplementationOnce(async (_n: unknown, _p: unknown, _epoch: unknown, current: any) => {
    room.createdAt = "replacement";
    return current();
  });
  expect(await deliver()).toBe(false);
  expect(fm.fleetConfig.instances[child].sub_topic.state).toBe("open");
  expect(await deliver()).toBe(false);
  expect(send).toHaveBeenCalledTimes(2);
});

it("rejects a different native thread or channel in the same guild at admission and recovery", async () => {
  const { fm, h, issue, create } = await roomRig();
  expect(await issue()).toBe(t("subtopic.created"));
  const child = create.mock.calls[0]![1].name;
  const box = new DeliveryOutbox(join(h.dir, "other-thread.db"), "boot", { requestContextDispatchVersion: 1 });
  try {
    box.activateRequestContextBarrier();
    Object.assign(fm, { deliveryOutbox: box, managerBootId: "boot", ensureDeliveryOutbox: () => {} });
    const admit = fm.makeRequestContextHumanAdmission();
    for (const roomId of ["3", "2", "9"]) {
      const basis = { kind: "guild" as const, id: "1", roomId };
      const origin = nativeHumanOrigin("discord", "discord", "user", "Ann", false, "msg-" + roomId, undefined, basis)!;
      if (roomId !== "3") expect(() => admit(child, { type: "fleet_inbound", meta: { chat_id: "1", thread_id: "3" } }, origin, "Hello"))
        .toThrow("Accepted Classic admission basis is unavailable");
      // Persist independent evidence, bypassing the admission under test to exercise recovery itself.
      const saved = box.createHumanReceiptWithRequestContext({
        targetInstance: child, originalBody: "Hello", origin, inputKind: "fleet_inbound", managerBootId: "boot",
      }, {
        incarnation: fm.contactGeneration(child), room: { restricted: true }, web: null,
        classic: { ...basis, adapterId: "discord" }, platform: () => "discord",
        route: { kind: "room", adapterId: "discord", chatId: "1", threadId: roomId },
      });
      expect(saved.context.ingress).toBe("restricted-room");
      expect(fm.requestContextNativeAdmissionCurrent(saved.context)).toBe(roomId === "3");
    }
  } finally { box.close(); }
});

it("M-5028: /ctx typed in a sub-topic thread acts on its child, and a closed thread is no agent", async () => {
  const { h, fm, issue, config, dispatch } = await slashRig();
  expect(await issue()).toBe(t("subtopic.created"));
  const child = Object.keys(config.instances).find(name => name !== "dev")!;
  await vi.waitFor(() => expect(fm.discordChildren?.childOfThread("3", "discord")).toBe(child));
  const ctx = vi.spyOn(fm.topicCommands, "getCtxText").mockResolvedValue("CTX");
  const respond = vi.fn(async (_text: string) => undefined);
  const base = dispatch.mock.calls[0]![0];
  await fm.dispatchSlash({ ...base, command: "ctx", channelId: "3", respond }, "discord", h.adapter);
  expect(ctx).toHaveBeenCalledWith(child);
  expect(respond).toHaveBeenCalledWith("CTX");
  // The same thread once closed: no live child, so the command says there is no active agent.
  (fm.discordChildren as any).bindings.get(child).closed = true;
  const closed = vi.fn(async (_text: string) => undefined);
  await fm.dispatchSlash({ ...base, command: "ctx", channelId: "3", respond: closed }, "discord", h.adapter);
  expect(closed).toHaveBeenCalledWith(t("classic.no_agent"));
});

// M-5028 (#5711): the ClassicBot room's bot is a sibling Discord connection, and only that connection lists the admin.
async function siblingRoomRig() {
  const rig = await roomRig();
  rig.config.channels = [
    { id: "discord", type: "discord", mode: "topic", group_id: "1", access: { mode: "open", allowed_users: ["user"] } },
    { id: "classic-discord", type: "discord", mode: "topic", group_id: "1", access: { mode: "open", allowed_users: ["sib"] } },
  ];
  rig.fm.routing.rebuild(rig.config);
  return rig;
}

it("M-5028: a sibling-listed admin starts /subtopic in a ClassicBot room, and a non-admin is refused", async () => {
  const { issue, create, h } = await siblingRoomRig();
  expect(await issue({ user: { id: "sib", username: "Sib", bot: false } })).toBe(t("subtopic.created"));
  expect(create).toHaveBeenCalledOnce();
  expect(h.starter.startThread).toHaveBeenCalledOnce();
  expect(await issue({ user: { id: "other", username: "Other", bot: false } })).toBe(t("admin.required"));
  expect(create).toHaveBeenCalledOnce();
});

it("M-5028: an admin removed from the sibling list while the sub-topic is created is refused at commit", async () => {
  const { issue, create, config, h } = await siblingRoomRig();
  const original = create.getMockImplementation()!;
  create.mockImplementationOnce(async (args: any, sub: any) => {
    config.channels[1].access.allowed_users = [];
    return original(args, sub);
  });
  // The commit-time recheck stops the start: no Discord thread, and the person is told it was not confirmed.
  expect(await issue({ user: { id: "sib", username: "Sib", bot: false } })).toBe(t("subtopic.unconfirmed"));
  expect(h.starter.startThread).not.toHaveBeenCalled();
});
