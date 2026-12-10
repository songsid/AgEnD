import { installTmuxProcessFixture } from "./helpers/tmux-process-stub.js";
installTmuxProcessFixture();
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { FleetManager, resolveReplyThreadId } from "../src/fleet-manager.js";
import { TopicCommands } from "../src/topic-commands.js";
import { join, basename } from "node:path";
import { mkdirSync, rmSync, writeFileSync, readFileSync, symlinkSync, chmodSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import yaml from "js-yaml";
import { ClassicChannelManager, getClassicBackendChoices, readClassicLastActivityAt } from "../src/classic-channel-manager.js";
import { KNOWN_BACKENDS, validateFleetConfig } from "../src/config-validator.js";
import { IpcServer } from "../src/channel/ipc-bridge.js";
import type { InstanceConfig } from "../src/types.js";
import { setUsageFetcherForTests } from "../src/usage/usage-api.js";
import { DeliveryOutbox } from "../src/delivery-outbox.js";
import { settleFleetWrites } from "./helpers/fleet-scratch-dir.js";

/**
 * An InstanceConfig as loadFleetConfig would hand it over: the three fields
 * below are always filled from defaults, so a test assigning fleetConfig
 * directly has to supply them too or it is describing a shape the fleet never
 * actually sees.
 */
const instance = (over: Partial<InstanceConfig> & { working_directory: string }): InstanceConfig => ({
  restart_policy: { max_retries: 0, backoff: "linear", reset_after: 0 },
  context_guardian: { grace_period_ms: 600_000, max_age_hours: 0 },
  log_level: "info",
  ...over,
});

describe("FleetManager", () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = join(tmpdir(), `ccd-fleet-${Date.now()}`);
    mkdirSync(tmpDir, { recursive: true });
  });

  afterEach(() => {
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it("durably admits silent raw schedules before acknowledging each stable run", async () => {
    const fm = new FleetManager(tmpDir);
    (fm as any).shuttingDown = true; // keep the dispatcher idle while asserting admission
    const outbox = new DeliveryOutbox(join(tmpDir, "delivery-outbox.db"), fm.managerBootId);
    fm.deliveryOutbox = outbox;
    const schedule = {
      id: "silent-schedule-1", cron: "0 9 * * *", at: null,
      message: "  /compact\n--keep-space  \n", source: "scheduler-source", target: "scheduled-worker",
      reply_chat_id: "chat", reply_thread_id: null, label: "compact", enabled: true,
      timezone: "UTC", silent: true, created_at: "2026-09-29T00:00:00.000Z",
      last_triggered_at: null, last_status: null,
    };
    let expectedRowsAtAck = 1;
    const recordRun = vi.fn((_id: string, _status: string, _detail?: string) => {
      expect(outbox.listPending().filter(row => row.kind === "raw_paste")).toHaveLength(expectedRowsAtAck);
      // Outbox commit precedes each scheduler ACK.
    });
    (fm as any).scheduler = { recordRun };

    await (fm as any).handleScheduleTrigger(schedule, "2026-09-29T09:00:00.000Z");
    const first = outbox.listPending()[0]!;
    expect(first).toMatchObject({
      kind: "raw_paste",
      operationId: "schedule:silent-schedule-1:2026-09-29T09:00:00.000Z",
      sourceInstance: "scheduler-source",
      targetInstance: "scheduled-worker",
      payload: {
        type: "raw_paste",
        content: "  /compact\n--keep-space  \n",
        schedule_id: "silent-schedule-1",
        schedule_run_id: "2026-09-29T09:00:00.000Z",
      },
    });
    expect(recordRun).toHaveBeenLastCalledWith("silent-schedule-1", "queued", expect.stringContaining(first.deliveryId));

    await (fm as any).handleScheduleTrigger(schedule, "2026-09-29T09:00:00.000Z");
    expect(outbox.listPending().filter(row => row.kind === "raw_paste")).toHaveLength(1);
    expectedRowsAtAck = 2;
    await (fm as any).handleScheduleTrigger(schedule, "2026-09-30T09:00:00.000Z");
    expect(outbox.listPending().filter(row => row.kind === "raw_paste")).toHaveLength(2);
    expect(outbox.listPending().filter(row => row.kind === "raw_paste").map(row => row.payload.content))
      .toEqual([schedule.message, schedule.message]);
    outbox.close();
  });

  it("detects stopped instance (no PID)", () => {
    const fm = new FleetManager(tmpDir);
    mkdirSync(join(tmpDir, "instances/test"), { recursive: true });
    expect(fm.getInstanceStatus("test")).toBe("stopped");
  });

  it("getUiStatus includes classic instances (View sidebar context_pct)", () => {
    const fm = new FleetManager(tmpDir);
    fm.fleetConfig = {
      defaults: { backend: "kiro-cli" },
      instances: { "fleet-only": { working_directory: "/tmp" } },
    } as any;
    const classicChannels = new ClassicChannelManager(tmpDir, fm.logger);
    classicChannels.setPrimaryAdapterId("discord");
    classicChannels.register("channel-1", "discord", "classic-room", "Room", "owner", "codex");
    fm.classicChannels = classicChannels;

    const ui = fm.getUiStatus() as { instances: Array<{ name: string; context_pct: number | null }> };
    const names = ui.instances.map(i => i.name);
    expect(names).toContain("fleet-only");
    // Classic was previously omitted → /api/profiles live map miss → ctx always null (not 0)
    expect(names).toContain("classic-room");
    const classic = ui.instances.find(i => i.name === "classic-room");
    expect(classic).toMatchObject({
      name: "classic-room",
    });
    // context_pct can be null when no statusline/pane available
    expect(classic?.context_pct === null || typeof classic?.context_pct === "number").toBe(true);
  });

  it("getUiStatus includes backend/model/effort aligned with /ctx", () => {
    const fm = new FleetManager(tmpDir);
    fm.fleetConfig = {
      defaults: { backend: "kiro-cli", effort: "high" },
      instances: {
        "with-effort": { working_directory: "/tmp", effort: "max" },
        "default-effort": { working_directory: "/tmp" },
        "codex-inst": { working_directory: "/tmp", backend: "codex" },
      },
    } as any;
    mkdirSync(join(tmpDir, "instances/with-effort"), { recursive: true });
    mkdirSync(join(tmpDir, "instances/default-effort"), { recursive: true });
    mkdirSync(join(tmpDir, "instances/codex-inst"), { recursive: true });

    const ui = fm.getUiStatus() as { instances: Array<{ name: string; backend: string; model: string; effort: string | null }> };

    // Backend: instance override or fleet default
    expect(ui.instances.find(i => i.name === "with-effort")?.backend).toBe("kiro-cli");
    expect(ui.instances.find(i => i.name === "codex-inst")?.backend).toBe("codex");

    // Model: uses modelDisplayForInstance (resolved, not raw statusline)
    expect(ui.instances.find(i => i.name === "with-effort")?.model).toBeDefined();

    // Effort: instance > fleet-default > null
    expect(ui.instances.find(i => i.name === "with-effort")?.effort).toBe("max");
    expect(ui.instances.find(i => i.name === "default-effort")?.effort).toBe("high");
  });

  it("collects usage providers from running and paused fleet and Classic instances", () => {
    const fm = new FleetManager(tmpDir);
    fm.fleetConfig = {
      defaults: { backend: "kiro-cli" },
      instances: {
        "fleet-codex": { working_directory: tmpDir, backend: "codex" },
        "fleet-default": { working_directory: tmpDir },
        "fleet-opencode": { working_directory: tmpDir, backend: "opencode" },
        "paused-claude": { working_directory: tmpDir, backend: "claude-code" },
        "stopped-agy": { working_directory: tmpDir, backend: "antigravity" },
      },
    } as any;
    fm.lifecycle.daemons.set("fleet-codex", { getProcessStatus: () => "running" } as any);
    fm.lifecycle.daemons.set("fleet-default", { getProcessStatus: () => "running" } as any);
    fm.lifecycle.daemons.set("fleet-opencode", { getProcessStatus: () => "running" } as any);
    vi.spyOn(fm.lifecycle, "isPaused").mockImplementation(name => name === "paused-claude");

    const classicChannels = new ClassicChannelManager(tmpDir, fm.logger);
    classicChannels.setPrimaryAdapterId("discord");
    classicChannels.register("channel-1", "discord", "classic-room", "Room", "owner", "grok");
    fm.classicChannels = classicChannels;
    fm.lifecycle.daemons.set("classic-room", { getProcessStatus: () => "running" } as any);

    expect([...fm.getActiveUsageProviderIds()].sort()).toEqual(["claude", "codex", "grok", "kiro"]);
    expect(fm.getActiveUsageProviderIds().has("antigravity")).toBe(false);
    expect([...fm.getActiveBackendIds()].sort()).toEqual([
      "claude-code", "codex", "grok", "kiro-cli", "opencode",
    ]);
    expect(fm.getActiveBackendIds().has("antigravity")).toBe(false);
  });

  it("scopes Discord usage presence to each adapter's fleet and Classic instances", async () => {
    const fm = new FleetManager(tmpDir);
    fm.fleetConfig = {
      defaults: { backend: "claude-code" },
      channels: [
        { id: "discord-primary", type: "discord" },
        { id: "discord-secondary", type: "discord" },
      ],
      instances: {
        "primary-claude": { working_directory: tmpDir, channel_id: "discord-primary", backend: "claude-code" },
        "primary-codex": { working_directory: tmpDir, channel_id: "discord-primary", backend: "codex" },
        "secondary-grok": { working_directory: tmpDir, channel_id: "discord-secondary", backend: "grok" },
        "unavailable-kiro": { working_directory: tmpDir, channel_id: "discord-unavailable", backend: "kiro-cli" },
      },
    } as any;
    vi.spyOn(fm, "getInstanceStatus").mockReturnValue("running");

    const classic = new ClassicChannelManager(tmpDir, fm.logger);
    classic.setPrimaryAdapterId("discord-primary");
    classic.register("classic-primary", "discord-primary", "classic-codex", "Classic", "owner", "codex");
    classic.register("classic-secondary", "discord-secondary", "classic-antigravity", "Classic 2", "owner", "antigravity");
    fm.classicChannels = classic;

    const primaryActivity = vi.fn<(text: string) => boolean>(() => true);
    const secondaryActivity = vi.fn<(text: string) => boolean>(() => true);
    const emptyActivity = vi.fn<(text: string) => boolean>(() => true);
    const unavailableActivity = vi.fn<(text: string) => boolean>(() => true);
    fm.adapters.set("discord-primary", {
      id: "discord-primary", type: "discord", setActivity: primaryActivity,
    } as any);
    fm.adapters.set("discord-secondary", {
      id: "discord-secondary", type: "discord", setActivity: secondaryActivity,
    } as any);
    fm.adapters.set("discord-empty", {
      id: "discord-empty", type: "discord", setActivity: emptyActivity,
    } as any);
    fm.adapters.set("discord-unavailable", {
      id: "discord-unavailable", type: "discord", setActivity: unavailableActivity,
    } as any);

    let claudePercent = 81;
    const usagePayload = async () => ({
      fetchedAt: "2026-09-23T00:00:00.000Z",
      providers: [
        { id: "claude", name: "Claude", status: "ok" as const, metrics: [{ label: "Weekly", type: "percent" as const, used: claudePercent }] },
        { id: "codex", name: "Codex", status: "ok" as const, metrics: [{ label: "Weekly", type: "percent" as const, used: 35 }] },
        { id: "grok", name: "Grok", status: "ok" as const, metrics: [{ label: "Weekly", type: "percent" as const, used: 58 }] },
        { id: "antigravity", name: "Antigravity", status: "ok" as const, metrics: [{ label: "Weekly", type: "percent" as const, used: 13 }] },
        { id: "kiro", name: "Kiro", status: "error" as const, error: "provider unavailable", metrics: [] },
      ],
    });
    setUsageFetcherForTests(usagePayload);
    try {
      await (fm as any).refreshDiscordUsagePresence();

      expect(primaryActivity).toHaveBeenCalledWith("⚡ Claude 81% | Codex 35%");
      expect(secondaryActivity).toHaveBeenCalledWith("⚡ Grok 58% | Antigravity 13%");
      expect(emptyActivity).toHaveBeenCalledWith("⚡ Usage unavailable");
      expect(unavailableActivity).toHaveBeenCalledWith("⚡ Usage unavailable");
      expect(primaryActivity.mock.calls[0][0]).not.toContain("Grok");
      expect(secondaryActivity.mock.calls[0][0]).not.toContain("Claude");

      // The in-flight promise must be cleared after completion so the next
      // scheduled tick publishes a fresh snapshot rather than returning the
      // already-resolved first refresh promise.
      claudePercent = 82;
      setUsageFetcherForTests(usagePayload);
      await (fm as any).refreshDiscordUsagePresence();
      expect(primaryActivity).toHaveBeenNthCalledWith(2, "⚡ Claude 82% | Codex 35%");
    } finally {
      setUsageFetcherForTests(null);
    }
  });

  it("coalesces eager presence refresh requests from a startup herd", async () => {
    vi.useFakeTimers();
    try {
      const fm = new FleetManager(tmpDir);
      const refresh = vi.spyOn(fm as any, "refreshDiscordUsagePresence").mockResolvedValue(undefined);
      const interval = setInterval(() => {}, 60_000);
      (fm as any).discordPresenceTimer = interval;
      for (let i = 0; i < 8; i++) (fm as any).requestDiscordUsagePresenceRefresh();
      await vi.advanceTimersByTimeAsync(49);
      expect(refresh).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(refresh).toHaveBeenCalledTimes(1);
      clearInterval(interval);
      if ((fm as any).discordPresenceEagerTimer) clearTimeout((fm as any).discordPresenceEagerTimer);
    } finally {
      vi.useRealTimers();
    }
  });

  it("requests an eager presence refresh after an instance comes online", async () => {
    const fm = new FleetManager(tmpDir);
    const request = vi.spyOn(fm as any, "requestDiscordUsagePresenceRefresh");
    vi.spyOn(fm.lifecycle, "start").mockResolvedValue(undefined);
    vi.spyOn(fm, "connectIpcToInstance").mockResolvedValue(undefined);

    await fm.startInstance("eager-worker", instance({ working_directory: tmpDir }), false);

    expect(request).toHaveBeenCalledTimes(1);
  });

  it("uses claude-code when neither the instance nor fleet defaults specify a backend", () => {
    const fm = new FleetManager(tmpDir);
    fm.fleetConfig = {
      defaults: {},
      instances: { "default-backend": { working_directory: tmpDir } },
    } as any;
    fm.lifecycle.daemons.set("default-backend", { getProcessStatus: () => "running" } as any);

    expect([...fm.getActiveUsageProviderIds()]).toEqual(["claude"]);
  });

  describe("deterministic adapter binding", () => {
    const primaryConfig = {
      id: "discord-primary",
      type: "discord",
      mode: "topic",
      bot_token_env: "PRIMARY_TOKEN",
      group_id: "guild-primary",
      access: { mode: "open" },
    } as any;
    const secondaryConfig = {
      id: "discord-secondary",
      type: "discord",
      mode: "topic",
      bot_token_env: "SECONDARY_TOKEN",
      group_id: "guild-secondary",
      access: { mode: "open" },
    } as any;

    function addWorld(fm: FleetManager, config: any, adapter: any): void {
      const id = config.id ?? config.type;
      fm.worlds.set(id, {
        id,
        adapter,
        channelConfig: config,
        groupId: String(config.group_id ?? ""),
      } as any);
    }

    it("uses channels[0] for an unbound fleet instance regardless of world startup order", () => {
      const fm = new FleetManager(tmpDir);
      const primary = { id: "discord-primary" } as any;
      const secondary = { id: "discord-secondary" } as any;
      fm.fleetConfig = {
        defaults: {},
        channels: [primaryConfig, secondaryConfig],
        instances: {
          implicit: { working_directory: tmpDir },
          explicit: { working_directory: tmpDir, channel_id: "discord-secondary" },
        },
      } as any;
      fm.adapter = primary;

      // Secondary wins the async insertion race. Configuration order must still
      // define the primary identity.
      addWorld(fm, secondaryConfig, secondary);
      addWorld(fm, primaryConfig, primary);

      expect(fm.primaryWorld?.id).toBe("discord-primary");
      expect(fm.getAdapterForInstance("implicit")).toBe(primary);
      expect(fm.getWorldForInstance("implicit")?.id).toBe("discord-primary");
      expect(fm.getGroupIdForInstance("implicit")).toBe("guild-primary");
      expect(fm.getAdapterForInstance("explicit")).toBe(secondary);

      // A sibling bot observing the same guild must not claim either identity.
      fm.bindInstanceAdapter("implicit", "discord-secondary", true);
      fm.bindInstanceAdapter("explicit", "discord-primary", true);
      expect(fm.getAdapterForInstance("implicit")).toBe(primary);
      expect(fm.getAdapterForInstance("explicit")).toBe(secondary);

      // Reconnect/replacement does not depend on insertion order or prior object identity.
      const reconnectedPrimary = { id: "discord-primary-reconnected" } as any;
      fm.worlds.delete("discord-primary");
      addWorld(fm, primaryConfig, reconnectedPrimary);
      fm.adapter = reconnectedPrimary;
      expect(fm.getAdapterForInstance("implicit")).toBe(reconnectedPrimary);
      expect(fm.primaryWorld?.id).toBe("discord-primary");
    });

    it("keeps ClassicBot on its persisted adapter and defaults legacy entries to channels[0]", () => {
      const fm = new FleetManager(tmpDir);
      const primary = { id: "discord-primary", setOpenChannels: vi.fn() } as any;
      const secondary = { id: "discord-secondary", setOpenChannels: vi.fn() } as any;
      fm.fleetConfig = {
        defaults: {},
        channels: [primaryConfig, secondaryConfig],
        instances: {},
      } as any;
      fm.adapter = primary;
      addWorld(fm, secondaryConfig, secondary);
      addWorld(fm, primaryConfig, primary);

      const classic = new ClassicChannelManager(tmpDir, fm.logger);
      classic.setPrimaryAdapterId("discord-primary");
      classic.register("channel-primary", undefined, "classic-primary", "Primary", "owner");
      classic.register("channel-secondary", "discord-secondary", "classic-secondary", "Secondary", "owner");
      fm.classicChannels = classic;
      (fm as any).reregisterClassicChannels();

      expect(fm.getAdapterForInstance("classic-primary")).toBe(primary);
      expect(fm.getAdapterForInstance("classic-secondary")).toBe(secondary);

      fm.bindInstanceAdapter("classic-primary", "discord-secondary", true);
      fm.bindInstanceAdapter("classic-secondary", "discord-primary", true);
      expect(fm.getAdapterForInstance("classic-primary")).toBe(primary);
      expect(fm.getAdapterForInstance("classic-secondary")).toBe(secondary);
    });

    it("canonicalizes fleet inbound reply context even when the secondary adapter wins delivery", async () => {
      const fm = new FleetManager(tmpDir);
      const primary = {
        id: "discord-primary",
        type: "discord",
        react: vi.fn().mockResolvedValue(undefined),
        sendText: vi.fn().mockResolvedValue({ messageId: "reply-1", chatId: "guild-primary" }),
      } as any;
      const secondary = {
        id: "discord-secondary",
        type: "discord",
        react: vi.fn().mockResolvedValue(undefined),
        sendText: vi.fn().mockResolvedValue({ messageId: "wrong-reply", chatId: "guild-secondary" }),
      } as any;
      fm.fleetConfig = {
        defaults: {},
        channels: [primaryConfig, secondaryConfig],
        instances: {
          implicit: { working_directory: tmpDir, topic_id: "topic-1" },
        },
      } as any;
      fm.adapter = primary;
      addWorld(fm, secondaryConfig, secondary);
      addWorld(fm, primaryConfig, primary);
      fm.routing.rebuild(fm.fleetConfig!);

      vi.spyOn((fm as any).topicCommands, "handleInstanceCommand").mockResolvedValue(false);
      vi.spyOn((fm as any).topicCommands, "handleGeneralCommand").mockResolvedValue(false);
      vi.spyOn(fm as any, "sendCancelButton").mockResolvedValue(undefined);
      const deliver = vi.spyOn(fm, "deliverToInstance").mockResolvedValue(undefined);

      await (fm as any).handleInboundMessage({
        source: "discord",
        adapterId: "discord-secondary",
        chatId: "guild-primary",
        threadId: "topic-1",
        messageId: "message-1",
        userId: "user-1",
        username: "user",
        text: "hello",
        timestamp: new Date(),
      });

      const inbound = deliver.mock.calls[0][1] as { meta: { adapter_id: string } };
      expect(inbound.meta.adapter_id).toBe("discord-primary");

      await (fm as any).handleOutboundFromInstance("implicit", {
        type: "fleet_outbound",
        tool: "reply",
        args: { chat_id: "guild-primary", text: "hello back" },
        requestId: 1,
        adapterId: inbound.meta.adapter_id,
      });
      await vi.waitFor(() => expect(primary.sendText).toHaveBeenCalledOnce());
      expect(secondary.sendText).not.toHaveBeenCalled();
    });

    it("canonicalizes General inbound reply context to its configured adapter", async () => {
      const fm = new FleetManager(tmpDir);
      const primary = {
        id: "discord-primary",
        type: "discord",
        react: vi.fn().mockResolvedValue(undefined),
      } as any;
      const secondary = {
        id: "discord-secondary",
        type: "discord",
        react: vi.fn().mockResolvedValue(undefined),
      } as any;
      fm.fleetConfig = {
        defaults: {},
        channels: [primaryConfig, secondaryConfig],
        instances: {
          general: { working_directory: tmpDir, general_topic: true },
        },
      } as any;
      fm.adapter = primary;
      addWorld(fm, secondaryConfig, secondary);
      addWorld(fm, primaryConfig, primary);
      fm.lifecycle.daemons.set("general", {} as any);

      vi.spyOn((fm as any).topicCommands, "handleInstanceCommand").mockResolvedValue(false);
      vi.spyOn((fm as any).topicCommands, "handleGeneralCommand").mockResolvedValue(false);
      vi.spyOn(fm as any, "sendCancelButton").mockResolvedValue(undefined);
      const deliver = vi.spyOn(fm, "deliverToInstance").mockResolvedValue(undefined);

      await (fm as any).handleInboundMessage({
        source: "discord",
        adapterId: "discord-secondary",
        chatId: "guild-primary",
        messageId: "message-general",
        userId: "user-1",
        username: "user",
        text: "hello general",
        timestamp: new Date(),
      });

      expect((deliver.mock.calls[0][1] as { meta: { adapter_id: string } }).meta.adapter_id).toBe("discord-primary");
    });

    /**
     * #752, reproduced from the live scheduler.db row that caused it.
     *
     * A schedule created in the Telegram world ("Dopo 每日工作日誌回報") stored
     * that world's reply coordinates — the Telegram group id and forum topic
     * 245 — but targets the Discord instance of the same team. The trigger
     * paired those coordinates with the TARGET's adapter, the daemon overwrote
     * its chat context with them, and every reply on that turn then asked
     * Discord for `/channels/245`: DiscordAPIError 10003 Unknown Channel.
     *
     * Because each trigger re-seeded it, the instance stayed broken for as long
     * as nobody spoke to it — an hour and a half in the reported case — and
     * recovered the instant a real inbound restored a same-world context.
     */
    it("does not seed a scheduled reply target that belongs to another channel world", async () => {
      const fm = new FleetManager(tmpDir);
      const discordConfig = { id: "discord", type: "discord", group_id: "1000000000000000201" } as any;
      const telegramConfig = { id: "telegram", type: "telegram", group_id: "-1000000000201" } as any;
      const discord = { id: "discord", type: "discord", sendText: vi.fn().mockResolvedValue({ messageId: "m" }) } as any;
      const telegram = { id: "telegram", type: "telegram", sendText: vi.fn().mockResolvedValue({ messageId: "m" }) } as any;
      fm.fleetConfig = {
        defaults: {},
        channels: [discordConfig, telegramConfig],
        instances: {
          "games-leader": { working_directory: tmpDir, topic_id: "1500000000000464899", channel_id: "discord" },
        },
      } as any;
      fm.adapter = discord;
      addWorld(fm, discordConfig, discord);
      addWorld(fm, telegramConfig, telegram);
      (fm as any).scheduler = { recordRun: vi.fn() };
      vi.spyOn(fm as any, "sendCancelButton").mockResolvedValue(undefined);
      const deliver = vi.spyOn(fm, "deliverToInstance").mockResolvedValue(undefined);

      await (fm as any).handleScheduleTrigger({
        id: "d399355e", cron: "0 9 * * *", at: null,
        message: "daily work log", source: "games-leader-t245", target: "games-leader",
        reply_chat_id: "-1000000000201",   // Telegram group
        reply_thread_id: "245",            // Telegram forum topic
        label: "Dopo 每日工作日誌回報", enabled: true, timezone: "Asia/Taipei", silent: false,
        created_at: "2026-08-17T00:00:00.000Z", last_triggered_at: null, last_status: null,
      });

      const meta = (deliver.mock.calls[0][1] as any).meta;
      // Seeding these would overwrite the daemon's own, correct-world context.
      expect(meta.chat_id, "a Telegram group is not addressable by Discord").toBeUndefined();
      expect(meta.thread_id, "a Telegram forum topic is not a Discord channel").toBeUndefined();
      // The adapter still says which world the instance lives in.
      expect(meta.adapter_id).toBe("discord");
      expect(meta.user).toBe("scheduler");
    });

    it("still seeds a reply target that is in the target's own world", async () => {
      const fm = new FleetManager(tmpDir);
      const discordConfig = { id: "discord", type: "discord", group_id: "1000000000000000201" } as any;
      const telegramConfig = { id: "telegram", type: "telegram", group_id: "-1000000000201" } as any;
      const discord = { id: "discord", type: "discord", sendText: vi.fn().mockResolvedValue({ messageId: "m" }) } as any;
      fm.fleetConfig = {
        defaults: {},
        channels: [discordConfig, telegramConfig],
        instances: {
          "games-leader": { working_directory: tmpDir, topic_id: "1500000000000464899", channel_id: "discord" },
        },
      } as any;
      fm.adapter = discord;
      addWorld(fm, discordConfig, discord);
      (fm as any).scheduler = { recordRun: vi.fn() };
      vi.spyOn(fm as any, "sendCancelButton").mockResolvedValue(undefined);
      const deliver = vi.spyOn(fm, "deliverToInstance").mockResolvedValue(undefined);

      await (fm as any).handleScheduleTrigger({
        id: "same-world", cron: "0 9 * * *", at: null,
        message: "daily work log", source: "games-leader", target: "games-leader",
        reply_chat_id: "1000000000000000201",
        reply_thread_id: "1500000000000464899",
        label: "in-world", enabled: true, timezone: "Asia/Taipei", silent: false,
        created_at: "2026-08-17T00:00:00.000Z", last_triggered_at: null, last_status: null,
      });

      const meta = (deliver.mock.calls[0][1] as any).meta;
      expect(meta.chat_id).toBe("1000000000000000201");
      expect(meta.thread_id).toBe("1500000000000464899");
    });

    /**
     * A chat id that matches no configured group is not evidence of anything —
     * a Classic channel or a DM looks exactly like this and works today. Only a
     * positive match against ANOTHER world's group id may suppress seeding;
     * treating "unrecognised" as "foreign" would silently stop seeding for
     * targets that are perfectly addressable.
     */
    it("still seeds a reply target that matches no configured group", async () => {
      const fm = new FleetManager(tmpDir);
      const discordConfig = { id: "discord", type: "discord", group_id: "1000000000000000201" } as any;
      const telegramConfig = { id: "telegram", type: "telegram", group_id: "-1000000000201" } as any;
      const discord = { id: "discord", type: "discord", sendText: vi.fn().mockResolvedValue({ messageId: "m" }) } as any;
      fm.fleetConfig = {
        defaults: {},
        channels: [discordConfig, telegramConfig],
        instances: {
          "classic-bot": { working_directory: tmpDir, topic_id: "9", channel_id: "discord" },
        },
      } as any;
      fm.adapter = discord;
      addWorld(fm, discordConfig, discord);
      (fm as any).scheduler = { recordRun: vi.fn() };
      vi.spyOn(fm as any, "sendCancelButton").mockResolvedValue(undefined);
      const deliver = vi.spyOn(fm, "deliverToInstance").mockResolvedValue(undefined);

      await (fm as any).handleScheduleTrigger({
        id: "classic", cron: "0 9 * * *", at: null,
        message: "check in", source: "classic-bot", target: "classic-bot",
        reply_chat_id: "778899001122334455",   // a Classic channel, not any group_id
        reply_thread_id: null,
        label: "classic", enabled: true, timezone: "Asia/Taipei", silent: false,
        created_at: "2026-08-17T00:00:00.000Z", last_triggered_at: null, last_status: null,
      });

      expect((deliver.mock.calls[0][1] as any).meta.chat_id).toBe("778899001122334455");
    });

    /**
     * A persona bot is a second Discord bot on the SAME guild (quickstart copies
     * `group_id: primary.group_id`), so one group id has two legitimate owners.
     * Judging ownership by the first match alone called the persona's own guild
     * "another world" and withheld a context it can address.
     */
    it("seeds a persona instance whose guild is shared with the primary bot", async () => {
      const fm = new FleetManager(tmpDir);
      const guild = "1000000000000000201";
      const primaryConfig = { id: "discord", type: "discord", group_id: guild } as any;
      const personaConfig = { id: "persona", type: "discord", group_id: guild } as any;
      const primary = { id: "discord", type: "discord", sendText: vi.fn().mockResolvedValue({ messageId: "m" }) } as any;
      const persona = { id: "persona", type: "discord", sendText: vi.fn().mockResolvedValue({ messageId: "m" }) } as any;
      fm.fleetConfig = {
        defaults: {},
        channels: [primaryConfig, personaConfig],
        instances: {
          "persona-bound": { working_directory: tmpDir, topic_id: "1500000000000464899", channel_id: "persona" },
        },
      } as any;
      fm.adapter = primary;
      addWorld(fm, primaryConfig, primary);
      addWorld(fm, personaConfig, persona);
      (fm as any).scheduler = { recordRun: vi.fn() };
      vi.spyOn(fm as any, "sendCancelButton").mockResolvedValue(undefined);
      const deliver = vi.spyOn(fm, "deliverToInstance").mockResolvedValue(undefined);

      await (fm as any).handleScheduleTrigger({
        id: "persona-schedule", cron: "0 9 * * *", at: null,
        message: "daily", source: "persona-bound", target: "persona-bound",
        reply_chat_id: guild, reply_thread_id: "1500000000000464899",
        label: "persona", enabled: true, timezone: "Asia/Taipei", silent: false,
        created_at: "2026-08-17T00:00:00.000Z", last_triggered_at: null, last_status: null,
      });

      const meta = (deliver.mock.calls[0][1] as any).meta;
      expect(meta.chat_id, "the persona shares this guild — it is not another world").toBe(guild);
      expect(meta.thread_id).toBe("1500000000000464899");
      expect(meta.adapter_id).toBe("persona");
    });

    it("seeds scheduled replies with the target instance's configured adapter", async () => {
      const fm = new FleetManager(tmpDir);
      const primary = {
        id: "discord-primary",
        type: "discord",
        sendText: vi.fn().mockResolvedValue({ messageId: "wrong-reply", chatId: "shared-guild" }),
      } as any;
      const secondary = {
        id: "discord-secondary",
        type: "discord",
        sendText: vi.fn().mockResolvedValue({ messageId: "reply-1", chatId: "shared-guild" }),
      } as any;
      fm.fleetConfig = {
        defaults: {},
        channels: [primaryConfig, secondaryConfig],
        instances: {
          scheduled: {
            working_directory: tmpDir,
            topic_id: "topic-2",
            channel_id: "discord-secondary",
          },
        },
      } as any;
      fm.adapter = primary;
      addWorld(fm, primaryConfig, primary);
      addWorld(fm, secondaryConfig, secondary);
      (fm as any).scheduler = { recordRun: vi.fn() };
      vi.spyOn(fm as any, "sendCancelButton").mockResolvedValue(undefined);
      const deliver = vi.spyOn(fm, "deliverToInstance").mockResolvedValue(undefined);

      await (fm as any).handleScheduleTrigger({
        id: "schedule-1",
        cron: "0 * * * *",
        at: null,
        message: "scheduled work",
        source: "scheduled",
        target: "scheduled",
        reply_chat_id: "shared-guild",
        reply_thread_id: "topic-2",
        label: "hourly",
        enabled: true,
        timezone: "Asia/Taipei",
        silent: false,
        created_at: "2026-08-17T00:00:00.000Z",
        last_triggered_at: null,
        last_status: null,
      });

      const trigger = deliver.mock.calls[0][1] as any;
      expect(trigger.meta.adapter_id).toBe("discord-secondary");

      // The daemon echoes this context adapter on fleet_outbound. Exercise the
      // real outbound router to prove that the configured persona sends it.
      await (fm as any).handleOutboundFromInstance("scheduled", {
        type: "fleet_outbound",
        tool: "reply",
        args: { chat_id: "shared-guild", text: "scheduled reply" },
        requestId: 1,
        adapterId: trigger.meta.adapter_id,
      });
      expect(secondary.sendText).toHaveBeenCalledOnce();
      expect(primary.sendText).not.toHaveBeenCalled();
    });

    it("keeps the raw inbound adapter in Classic reply context", async () => {
      const fm = new FleetManager(tmpDir);
      fm.fleetConfig = {
        defaults: {},
        channels: [primaryConfig, secondaryConfig],
        instances: {},
      } as any;
      const classic = new ClassicChannelManager(tmpDir, fm.logger);
      classic.setPrimaryAdapterId("discord-primary");
      classic.register("classic-channel", "discord-secondary", "classic-secondary", "Secondary", "owner");
      fm.classicChannels = classic;

      vi.spyOn(fm as any, "sendCancelButton").mockResolvedValue(undefined);
      const deliver = vi.spyOn(fm, "deliverToInstance").mockResolvedValue(undefined);
      await (fm as any).forwardToClassicInstance("classic-secondary", "hello", {
        source: "discord",
        adapterId: "discord-secondary",
        chatId: "classic-channel",
        threadId: "classic-channel",
        messageId: "message-2",
        userId: "user-1",
        username: "user",
        timestamp: new Date(),
      });

      expect((deliver.mock.calls[0][1] as { meta: { adapter_id: string } }).meta.adapter_id).toBe("discord-secondary");
    });

    it("warns only for an unbound general in a multi-channel fleet", () => {
      const fm = new FleetManager(tmpDir);
      const warn = vi.spyOn(fm.logger, "warn");
      const base = {
        defaults: {},
        channels: [primaryConfig, secondaryConfig],
        instances: {
          ambiguous: { working_directory: tmpDir, general_topic: true },
          explicit: { working_directory: tmpDir, general_topic: true, channel_id: "discord-secondary" },
          worker: { working_directory: tmpDir },
        },
      } as any;

      (fm as any).warnUnboundGeneralChannelIds(base);

      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledWith(
        expect.objectContaining({
          instance: "ambiguous",
          defaultAdapter: "discord-primary",
          availableAdapters: ["discord-primary", "discord-secondary"],
        }),
        expect.stringContaining("Set channel_id explicitly"),
      );

      warn.mockClear();
      (fm as any).warnUnboundGeneralChannelIds({
        ...base,
        channels: [primaryConfig],
        instances: { ambiguous: { working_directory: tmpDir, general_topic: true } },
      });
      expect(warn).not.toHaveBeenCalled();
    });
  });

  describe("IPC connection single-flight and orphan cleanup", () => {
    it("coalesces concurrent connect attempts into one live client", async () => {
      const fm = new FleetManager(tmpDir);
      const name = "ipc-connect-race";
      const instanceDir = fm.getInstanceDir(name);
      mkdirSync(instanceDir, { recursive: true });
      const server = new IpcServer(join(instanceDir, "channel.sock"));
      await server.listen();
      try {
        const first = fm.connectIpcToInstance(name);
        const second = fm.connectIpcToInstance(name);
        expect(first).toBe(second);
        await Promise.all([first, second]);
        await vi.waitFor(() => expect((server as any).clients.size).toBe(1));
        expect(fm.instanceIpcClients.get(name)?.connected).toBe(true);
      } finally {
        await fm.instanceIpcClients.get(name)?.close();
        await server.close();
      }
    });

    it("coalesces concurrent reconnect loops per instance", async () => {
      vi.useFakeTimers();
      try {
        const fm = new FleetManager(tmpDir);
        const name = "ipc-reconnect-race";
        fm.lifecycle.daemons.set(name, {} as any);
        const connectedClient = { connected: true } as any;
        const connect = vi.spyOn(fm, "connectIpcToInstance").mockImplementation(async () => {
          fm.instanceIpcClients.set(name, connectedClient);
        });

        const first = (fm as any).ipcReconnect(name) as Promise<void>;
        const second = (fm as any).ipcReconnect(name) as Promise<void>;
        expect(first).toBe(second);
        await vi.advanceTimersByTimeAsync(3_000);
        await Promise.all([first, second]);

        expect(connect).toHaveBeenCalledTimes(1);
      } finally {
        vi.useRealTimers();
      }
    });

    it("fully disposes a replaced IPC client", async () => {
      const fm = new FleetManager(tmpDir);
      const name = "ipc-replace";
      const instanceDir = fm.getInstanceDir(name);
      mkdirSync(instanceDir, { recursive: true });
      const server = new IpcServer(join(instanceDir, "channel.sock"));
      await server.listen();
      try {
        await fm.connectIpcToInstance(name);
        const oldClient = fm.instanceIpcClients.get(name)!;
        expect(oldClient.listenerCount("message")).toBeGreaterThan(0);

        await fm.connectIpcToInstance(name);
        await vi.waitFor(() => expect((server as any).clients.size).toBe(1));

        expect(fm.instanceIpcClients.get(name)).not.toBe(oldClient);
        expect(oldClient.connected).toBe(false);
        expect(oldClient.eventNames()).toEqual([]);
      } finally {
        await fm.instanceIpcClients.get(name)?.close();
        await server.close();
      }
    });

    it("ignores a delayed disconnect callback from a stale client", async () => {
      const fm = new FleetManager(tmpDir);
      const name = "ipc-stale-disconnect";
      const instanceDir = fm.getInstanceDir(name);
      mkdirSync(instanceDir, { recursive: true });
      const server = new IpcServer(join(instanceDir, "channel.sock"));
      await server.listen();
      try {
        await fm.connectIpcToInstance(name);
        const oldClient = fm.instanceIpcClients.get(name)!;
        // Capture the actual FleetManager listener to model EventEmitter's
        // in-progress listener snapshot while replacement disposes the client.
        const delayedDisconnect = oldClient.listeners("disconnect")[0] as () => void;

        await fm.connectIpcToInstance(name);
        const currentClient = fm.instanceIpcClients.get(name)!;
        expect(currentClient).not.toBe(oldClient);

        delayedDisconnect();

        expect(fm.instanceIpcClients.get(name)).toBe(currentClient);
        expect(currentClient.connected).toBe(true);
      } finally {
        fm.ipcStoppingInstances.add(name);
        await fm.instanceIpcClients.get(name)?.close();
        await server.close();
      }
    });

    it("recovers from an actual overflow without duplicate outbound delivery", async () => {
      const fm = new FleetManager(tmpDir);
      const name = "ipc-overflow";
      const instanceDir = fm.getInstanceDir(name);
      mkdirSync(instanceDir, { recursive: true });
      const server = new IpcServer(join(instanceDir, "channel.sock"));
      await server.listen();

      const sendText = vi.fn().mockResolvedValue({ messageId: "sent-1" });
      const adapter = {
        id: "test",
        type: "telegram",
        sendText,
        getChatId: () => "chat-1",
      } as any;
      fm.adapter = adapter;
      fm.worlds.set("test", { adapter } as any);
      fm.fleetConfig = {
        defaults: {},
        instances: {
          [name]: { working_directory: tmpDir, topic_id: "topic-1" },
        },
      } as any;
      fm.lifecycle.daemons.set(name, {} as any);

      try {
        await fm.connectIpcToInstance(name);
        expect((server as any).clients.size).toBe(1);
        const initialClient = fm.instanceIpcClients.get(name);

        // This is the production line-parser overflow path. socket.destroy()
        // also causes close (and may cause error), which previously spawned
        // multiple concurrent reconnect loops.
        server.broadcast({ type: "overflow-trigger", payload: "x".repeat(1_100_000) });

        await vi.waitFor(() => {
          expect(fm.instanceIpcClients.get(name)).not.toBe(initialClient);
          expect(fm.instanceIpcClients.get(name)?.connected).toBe(true);
          expect((server as any).clients.size).toBe(1);
        }, { timeout: 6_000, interval: 100 });

        server.broadcast({
          type: "fleet_outbound",
          tool: "reply",
          args: { chat_id: "chat-1", text: "HI" },
          requestId: 7,
        });
        await vi.waitFor(() => expect(sendText).toHaveBeenCalledTimes(1));
      } finally {
        fm.ipcStoppingInstances.add(name);
        await fm.instanceIpcClients.get(name)?.close();
        await server.close();
      }
    }, 10_000);
  });

  it("queues SIGHUP during startup and replays it after startup completes", async () => {
    const fm = new FleetManager(tmpDir);
    const reconcile = vi.spyOn(fm as any, "reconcileInstances").mockResolvedValue(undefined);

    (fm as any).handleSighup();
    expect(reconcile).not.toHaveBeenCalled();

    try {
      (fm as any).finishStartup();
      await vi.waitFor(() => expect(reconcile).toHaveBeenCalledTimes(1));
    } finally { await settleFleetWrites(fm); }   // M-4102: finishStartup leaves a write in flight; the teardown removes the dir
  });

  it("coalesces concurrent SIGHUP reconciliations into one follow-up run", async () => {
    const fm = new FleetManager(tmpDir);
    let releaseFirst!: () => void;
    const first = new Promise<void>(resolve => { releaseFirst = resolve; });
    const reconcile = vi.spyOn(fm as any, "reconcileInstances")
      .mockImplementationOnce(() => first)
      .mockResolvedValue(undefined);
    (fm as any).startupComplete = true;

    (fm as any).handleSighup();
    (fm as any).handleSighup();
    (fm as any).handleSighup();
    expect(reconcile).toHaveBeenCalledTimes(1);

    releaseFirst();
    await vi.waitFor(() => expect(reconcile).toHaveBeenCalledTimes(2));
  });

  it("#2482: on reload a paused instance is not reported as starting; a new one is (startInstance stubbed)", async () => {
    const configPath = join(tmpDir, "fleet.yaml");
    writeFileSync(configPath, ["instances:", "  paused-one:", "    working_directory: /tmp/p", "  fresh-one:", "    working_directory: /tmp/f", ""].join("\n"));
    const fm = new FleetManager(tmpDir);
    fm.loadConfig(configPath);
    vi.spyOn(fm.lifecycle, "isPaused").mockImplementation((name: string) => name === "paused-one");
    vi.spyOn(fm, "startInstance").mockResolvedValue(undefined);
    const info = vi.spyOn(fm.logger, "info").mockImplementation(() => {});
    const debug = vi.spyOn(fm.logger, "debug").mockImplementation(() => {});
    await (fm as any).reconcileInstances();
    const said = (spy: typeof info, msg: string) => spy.mock.calls.filter(c => c[1] === msg).map(c => (c[0] as { name: string }).name);
    expect(said(info, "Instance not running — starting")).toEqual(["fresh-one"]);
    expect(said(debug, "Paused instance in config — not started")).toEqual(["paused-one"]);
    expect(info.mock.calls.some(c => (c[0] as { name?: string })?.name === "paused-one")).toBe(false);
  });

  it("sends hot config over IPC without stopping the running instance", async () => {
    const configPath = join(tmpDir, "fleet.yaml");
    writeFileSync(configPath, [
      "defaults:",
      "  tool_progress: off",
      "instances:",
      "  one:",
      "    working_directory: /tmp/one",
      "",
    ].join("\n"));
    const fm = new FleetManager(tmpDir);
    fm.loadConfig(configPath);
    const runtimeConfig = structuredClone(fm.fleetConfig!.instances.one);
    const daemon = { getConfigSnapshot: () => runtimeConfig, applyConfigUpdate: vi.fn() } as any;
    const send = vi.fn(() => true);
    fm.lifecycle.daemons.set("one", daemon);
    (fm as any).instanceIpcClients.set("one", { connected: true, send });
    const stop = vi.spyOn(fm, "stopInstance").mockResolvedValue({ backgroundWorkEnded: false });
    const start = vi.spyOn(fm, "startInstance").mockResolvedValue(undefined);

    // Settings PATCH mutates FleetManager.fleetConfig before it persists and
    // sends SIGHUP. The runtime daemon still has the old value, so reconcile
    // must apply the effective value even when old/new config objects now agree.
    Object.assign(fm.fleetConfig!.instances.one, {
      tool_progress: "standard",
      reply_completion_guard: false,
      mcp_proxy_reply: true,
      auto_pause_after: 4,
      warm_cap: 8,
      display_name: "One",
      description: "Hot worker",
      tags: ["hot", "worker"],
      log_level: "debug",
    });
    writeFileSync(configPath, [
      "defaults:",
      "  tool_progress: standard",
      "  reply_completion_guard: false",
      "  mcp_proxy_reply: true",
      "  auto_pause_after: 4",
      "  warm_cap: 8",
      "  log_level: debug",
      "instances:",
      "  one:",
      "    working_directory: /tmp/one",
      "    display_name: One",
      "    description: Hot worker",
      "    tags: [hot, worker]",
      "",
    ].join("\n"));
    await (fm as any).reconcileInstances();

    expect(send).toHaveBeenCalledWith({
      type: "config_update",
      config: expect.objectContaining({
        tool_progress: "standard",
        reply_completion_guard: false,
        mcp_proxy_reply: true,
        auto_pause_after: 4,
        warm_cap: 8,
        display_name: "One",
        description: "Hot worker",
        tags: ["hot", "worker"],
        log_level: "debug",
      }),
    });
    expect(daemon.applyConfigUpdate).not.toHaveBeenCalled();
    expect(stop).not.toHaveBeenCalled();
    expect(start).not.toHaveBeenCalled();
  });

  it("hot-applies fleet behavior defaults to a running Classic instance through the full fallback", async () => {
    const configPath = join(tmpDir, "fleet.yaml");
    writeFileSync(configPath, [
      "defaults:",
      "  tool_progress: off",
      "  reply_completion_guard: true",
      "instances: {}",
      "",
    ].join("\n"));
    writeFileSync(join(tmpDir, "classicBot.yaml"), yaml.dump({
      channels: {
        "123456789012345678#discord": {
          channelId: "123456789012345678",
          adapterId: "discord",
          instanceName: "classic-one",
          name: "One",
        },
      },
    }));
    const fm = new FleetManager(tmpDir);
    fm.loadConfig(configPath);
    const classic = new ClassicChannelManager(tmpDir, fm.logger);
    classic.configureAdapters([{ id: "discord", type: "discord" }]);
    fm.classicChannels = classic;
    const getConfigSnapshot = vi.fn(() => ({ tool_progress: "off", reply_completion_guard: true }));
    const daemon = {
      getConfigSnapshot,
      applyConfigUpdate: vi.fn(),
    } as any;
    fm.lifecycle.daemons.set("classic-one", daemon);
    const send = vi.fn(() => true);
    (fm as any).instanceIpcClients.set("classic-one", { connected: true, send });
    const stop = vi.spyOn(fm, "stopInstance").mockResolvedValue({ backgroundWorkEnded: false });

    // Settings mutates the manager's config before it persists and sends
    // SIGHUP; the live daemon must still be recognized as stale.
    Object.assign(fm.fleetConfig!.defaults, {
      tool_progress: "verbose",
      reply_completion_guard: false,
    });
    writeFileSync(configPath, [
      "defaults:",
      "  tool_progress: verbose",
      "  reply_completion_guard: false",
      "instances: {}",
      "",
    ].join("\n"));
    await (fm as any).reconcileInstances();

    expect(send).toHaveBeenCalledWith({
      type: "config_update",
      config: { tool_progress: "verbose", reply_completion_guard: false },
    });
    expect(daemon.applyConfigUpdate).not.toHaveBeenCalled();
    expect(stop).not.toHaveBeenCalled();
    expect(getConfigSnapshot).toHaveBeenCalled();
  });

  it("hot-applies a Classic Settings behavior edit without stopping or restarting", async () => {
    const classicPath = join(tmpDir, "classicBot.yaml");
    const channel = (toolProgress: string, replyGuard: boolean) => yaml.dump({
      defaults: { tool_progress: "off", reply_completion_guard: true },
      channels: {
        "123456789012345678#discord": {
          channelId: "123456789012345678",
          adapterId: "discord",
          instanceName: "classic-one",
          name: "One",
          tool_progress: toolProgress,
          reply_completion_guard: replyGuard,
        },
      },
    });
    writeFileSync(classicPath, channel("standard", true));
    const fm = new FleetManager(tmpDir);
    fm.fleetConfig = { defaults: { tool_progress: "off", reply_completion_guard: true }, instances: {} } as any;
    const classic = new ClassicChannelManager(tmpDir, fm.logger);
    classic.configureAdapters([{ id: "discord", type: "discord" }]);
    fm.classicChannels = classic;
    const daemon = { applyConfigUpdate: vi.fn() } as any;
    fm.lifecycle.daemons.set("classic-one", daemon);
    const send = vi.fn(() => true);
    (fm as any).instanceIpcClients.set("classic-one", { connected: true, send });
    const stop = vi.spyOn(fm, "stopInstance").mockResolvedValue({ backgroundWorkEnded: false });
    const start = vi.spyOn(fm as any, "startClassicInstance").mockResolvedValue(undefined);

    writeFileSync(classicPath, channel("verbose", false));
    await fm.restartClassicInstanceFromSettings("classic-one", ["tool_progress", "reply_completion_guard"]);

    expect(send).toHaveBeenCalledWith({
      type: "config_update",
      config: { quota_notice: null, tool_progress: "verbose", reply_completion_guard: false, reply_triggers: false },
    });
    expect(daemon.applyConfigUpdate).not.toHaveBeenCalled();
    expect(stop).not.toHaveBeenCalled();
    expect(start).not.toHaveBeenCalled();
  });

  it("hot-applies a Classic behavior edit through the production reload poll body", async () => {
    const classicPath = join(tmpDir, "classicBot.yaml");
    const channel = (toolProgress: string, replyGuard: boolean) => yaml.dump({
      channels: {
        "123456789012345678#discord": {
          channelId: "123456789012345678",
          adapterId: "discord",
          instanceName: "classic-one",
          name: "One",
          tool_progress: toolProgress,
          reply_completion_guard: replyGuard,
        },
      },
    });
    writeFileSync(classicPath, channel("standard", true));
    const fm = new FleetManager(tmpDir);
    fm.fleetConfig = { defaults: { tool_progress: "off", reply_completion_guard: true }, instances: {} } as any;
    const classic = new ClassicChannelManager(tmpDir, fm.logger);
    classic.configureAdapters([{ id: "discord", type: "discord" }]);
    fm.classicChannels = classic;
    fm.lifecycle.daemons.set("classic-one", { applyConfigUpdate: vi.fn() } as any);
    const send = vi.fn(() => true);
    (fm as any).instanceIpcClients.set("classic-one", { connected: true, send });
    const stop = vi.spyOn(fm, "stopInstance").mockResolvedValue({ backgroundWorkEnded: false });

    writeFileSync(classicPath, channel("verbose", false));
    const future = new Date(Date.now() + 2_000);
    utimesSync(classicPath, future, future);
    await (fm as any).reloadClassicConfigFromDisk();

    expect(send).toHaveBeenCalledWith({
      type: "config_update",
      config: { tool_progress: "verbose", reply_completion_guard: false },
    });
    expect(stop).not.toHaveBeenCalled();
  });

  it("starts Classic with channel behavior overrides, preserving explicit false over true defaults", async () => {
    const previousAgendHome = process.env.AGEND_HOME;
    process.env.AGEND_HOME = tmpDir;
    try {
    writeFileSync(join(tmpDir, "classicBot.yaml"), yaml.dump({
      defaults: { tool_progress: "standard", reply_completion_guard: true },
      channels: {
        "123456789012345678#discord": {
          channelId: "123456789012345678",
          adapterId: "discord",
          instanceName: "classic-one",
          name: "One",
          tool_progress: "verbose",
          reply_completion_guard: false,
        },
      },
    }));
    const fm = new FleetManager(tmpDir);
    fm.fleetConfig = {
      defaults: { tool_progress: "off", reply_completion_guard: true },
      instances: {},
    } as any;
    const classic = new ClassicChannelManager(tmpDir, fm.logger);
    classic.configureAdapters([{ id: "discord", type: "discord" }]);
    fm.classicChannels = classic;
    const start = vi.spyOn(fm, "startInstance").mockResolvedValue(undefined);

    await (fm as any).startClassicInstance("classic-one", "claude-code");

    expect(start).toHaveBeenCalledWith(
      "classic-one",
      expect.objectContaining({
        tool_progress: "verbose",
        reply_completion_guard: false,
      }),
      false,
      "classic",
      false,
      undefined,
    );
    } finally {
      if (previousAgendHome === undefined) delete process.env.AGEND_HOME;
      else process.env.AGEND_HOME = previousAgendHome;
    }
  });

  it.each([
    ["backend", "kiro-cli"],
    ["working_directory", "/tmp/two"],
  ])("restarts when the cold field %s changes", async (field, value) => {
    const configPath = join(tmpDir, "fleet.yaml");
    writeFileSync(configPath, "instances:\n  one:\n    backend: codex\n    working_directory: /tmp/one\n");
    const fm = new FleetManager(tmpDir);
    fm.loadConfig(configPath);
    const runtimeConfig = structuredClone(fm.fleetConfig!.instances.one);
    fm.lifecycle.daemons.set("one", { getConfigSnapshot: () => runtimeConfig } as any);
    const stop = vi.spyOn(fm, "stopInstance").mockResolvedValue({ backgroundWorkEnded: false });
    const start = vi.spyOn(fm, "startInstance").mockResolvedValue(undefined);

    // Mirror Settings PATCH's pre-SIGHUP in-memory mutation.
    (fm.fleetConfig!.instances.one as any)[field] = value;
    writeFileSync(configPath, [
      "instances:",
      "  one:",
      `    backend: ${field === "backend" ? value : "codex"}`,
      `    working_directory: ${field === "working_directory" ? value : "/tmp/one"}`,
      "",
    ].join("\n"));
    await (fm as any).reconcileInstances();

    expect(stop).toHaveBeenCalledWith("one");
    // #2910: this fixture has no channel — a web-only fleet, whose agents run in topic mode.
    expect(start).toHaveBeenCalledWith("one", expect.objectContaining({ [field]: value }), true);
  });

  it("keeps the running config when hot reload reads an empty fleet", async () => {
    const configPath = join(tmpDir, "fleet.yaml");
    writeFileSync(configPath, "instances:\n  one:\n    working_directory: /tmp/one\n  two:\n    working_directory: /tmp/two\n");
    const fm = new FleetManager(tmpDir);
    fm.loadConfig(configPath);
    fm.lifecycle.daemons.set("one", {} as any);
    fm.lifecycle.daemons.set("two", {} as any);
    const stop = vi.spyOn(fm, "stopInstance").mockResolvedValue({ backgroundWorkEnded: false });

    writeFileSync(configPath, "");
    await (fm as any).reconcileInstances();

    expect(stop).not.toHaveBeenCalled();
    expect(Object.keys(fm.fleetConfig!.instances)).toEqual(["one", "two"]);
  });

  it("rejects invalid or greater-than-50-percent hot-reload removals", async () => {
    const configPath = join(tmpDir, "fleet.yaml");
    writeFileSync(configPath, [
      "instances:",
      "  one:",
      "    working_directory: /tmp/one",
      "  two:",
      "    working_directory: /tmp/two",
      "  three:",
      "    working_directory: /tmp/three",
      "",
    ].join("\n"));
    const fm = new FleetManager(tmpDir);
    fm.loadConfig(configPath);
    const stop = vi.spyOn(fm, "stopInstance").mockResolvedValue({ backgroundWorkEnded: false });

    writeFileSync(configPath, "instances: []\n");
    await (fm as any).reconcileInstances();
    expect(stop).not.toHaveBeenCalled();
    expect(Object.keys(fm.fleetConfig!.instances)).toHaveLength(3);

    writeFileSync(configPath, "instances:\n  one:\n    working_directory: /tmp/one\n");
    await (fm as any).reconcileInstances();
    expect(stop).not.toHaveBeenCalled();
    expect(Object.keys(fm.fleetConfig!.instances)).toHaveLength(3);
  });

  it("allows a hot reload that removes exactly half of the instances", async () => {
    const configPath = join(tmpDir, "fleet.yaml");
    writeFileSync(configPath, "instances:\n  one:\n    working_directory: /tmp/one\n  two:\n    working_directory: /tmp/two\n");
    const fm = new FleetManager(tmpDir);
    fm.loadConfig(configPath);
    fm.lifecycle.daemons.set("one", {} as any);
    fm.lifecycle.daemons.set("two", {} as any);
    const stop = vi.spyOn(fm, "stopInstance").mockResolvedValue({ backgroundWorkEnded: false });

    writeFileSync(configPath, "instances:\n  one:\n    working_directory: /tmp/one\n");
    await (fm as any).reconcileInstances();

    expect(stop).toHaveBeenCalledTimes(1);
    expect(stop).toHaveBeenCalledWith("two");
    expect(Object.keys(fm.fleetConfig!.instances)).toEqual(["one"]);
  });

  it("clears stale idle state and reports crashed when the CLI pane dies", () => {
    const fm = new FleetManager(tmpDir);
    const instanceDir = fm.getInstanceDir("test");
    mkdirSync(instanceDir, { recursive: true });
    writeFileSync(join(instanceDir, "daemon.pid"), String(process.pid));

    (fm as any).cacheInstanceExecutionState("test", {
      state: "idle",
      observedAt: Date.now(),
      stateChangedAt: Date.now(),
      unchangedForMs: 5_000,
    });
    expect(fm.getInstanceExecutionState("test")).toBe("idle");
    expect(fm.getInstanceStatus("test")).toBe("running");

    (fm as any).cacheInstanceProcessStatus("test", "crashed");

    expect(fm.getInstanceExecutionState("test")).toBeNull();
    expect(fm.getInstanceStatus("test")).toBe("crashed");

    (fm as any).cacheInstanceProcessStatus("test", "running");
    expect(fm.getInstanceStatus("test")).toBe("running");
    // A recovered process remains state-less until its new pane is observed.
    expect(fm.getInstanceExecutionState("test")).toBeNull();
  });

  it("reads the newest ClassicBot chat-log activity and leaves unused instances empty", () => {
    expect(readClassicLastActivityAt(tmpDir, "classic-unused")).toBeNull();

    const logDir = join(tmpDir, "workspaces", "classic-active", "chat-logs");
    mkdirSync(logDir, { recursive: true });
    const oldLog = join(logDir, "2026-07-20.log");
    const newLog = join(logDir, "2026-07-21.log");
    writeFileSync(oldLog, "old\n");
    writeFileSync(newLog, "new\n");
    utimesSync(oldLog, new Date(1_000), new Date(1_000));
    utimesSync(newLog, new Date(2_000), new Date(2_000));

    expect(readClassicLastActivityAt(tmpDir, "classic-active")).toBe(2_000);
  });

  it("excludes the triggering ClassicBot message from forwarded chat-log context", async () => {
    const previousHome = process.env.AGEND_HOME;
    process.env.AGEND_HOME = tmpDir;
    try {
      const fm = new FleetManager(tmpDir);
      fm.classicChannels = {
        getAdapterIdByInstance: () => "discord",
        getChannelIdByInstance: () => "classic-channel",
        getContextLines: () => 5,
      } as any;
      const deliver = vi.spyOn(fm, "deliverToInstance").mockResolvedValue();
      vi.spyOn(fm as any, "sendCancelButton").mockResolvedValue(undefined);

      const tz = process.env.TZ || Intl.DateTimeFormat().resolvedOptions().timeZone;
      const today = new Date().toLocaleString("sv-SE", { timeZone: tz, hour12: false }).slice(0, 10);
      const logDir = join(tmpDir, "workspaces", "classic-dedup", "chat-logs");
      mkdirSync(logDir, { recursive: true });
      const logFile = join(logDir, `${today}.log`);
      const priorLine = `[${today}T09:00:00] <alice> earlier background message`;
      const currentLine = `[${today}T09:01:00] <bob> /chat current message\nsecond current line`;
      writeFileSync(logFile, `${priorLine}\n${currentLine}\n`);

      const msg = {
        chatId: "classic-channel",
        messageId: "message-1",
        userId: "user-1",
        username: "bob",
        source: "discord",
        timestamp: new Date(),
        adapterId: "discord",
      };
      await (fm as any).forwardToClassicInstance("classic-dedup", "current message\nsecond current line", msg);

      const firstContent = deliver.mock.calls[0][1].content as string;
      expect(firstContent).toContain(`[Chat log for context]\n${priorLine}`);
      expect(firstContent).not.toContain(currentLine);
      expect(firstContent.match(/current message/g)).toHaveLength(1);
      expect(firstContent.match(/second current line/g)).toHaveLength(1);

      deliver.mockClear();
      writeFileSync(logFile, `${currentLine}\n`);
      await (fm as any).forwardToClassicInstance("classic-dedup", "current message\nsecond current line", msg);

      expect(deliver.mock.calls[0][1].content).toBe("current message\nsecond current line");
    } finally {
      if (previousHome === undefined) delete process.env.AGEND_HOME;
      else process.env.AGEND_HOME = previousHome;
    }
  });

  it("detects crashed instance (stale PID)", () => {
    const fm = new FleetManager(tmpDir);
    const dir = join(tmpDir, "instances/test");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "daemon.pid"), "99999999");
    expect(fm.getInstanceStatus("test")).toBe("crashed");
  });

  it("reports an auto-paused daemon separately from running", () => {
    const fm = new FleetManager(tmpDir);
    vi.spyOn(fm.lifecycle, "isPaused").mockReturnValue(true);
    expect(fm.getInstanceStatus("test")).toBe("paused");
  });

  it("caches daemon execution-state snapshots for status surfaces", async () => {
    const fm = new FleetManager(tmpDir);
    fm.fleetConfig = { defaults: {}, instances: { test: instance({ working_directory: "/tmp" }) } };
    vi.spyOn(fm.lifecycle, "isPaused").mockReturnValue(false);

    (fm as any).cacheInstanceExecutionState("test", {
      state: "working",
      unchangedForMs: 250,
      observedAt: 1_000,
      stateChangedAt: 750,
    });

    expect(fm.getInstanceExecutionState("test")).toBe("working");
    expect((fm.getSysInfo().instances.find(i => i.name === "test") as any)?.state).toBe("working");
  });

  it("does not expose a stale execution state while paused", () => {
    const fm = new FleetManager(tmpDir);
    (fm as any).cacheInstanceExecutionState("test", { state: "idle" });
    vi.spyOn(fm.lifecycle, "isPaused").mockReturnValue(true);
    expect(fm.getInstanceExecutionState("test")).toBeNull();
  });

  it("treats only explicit channel allowed_users as fleet admins", () => {
    const fm = new FleetManager(tmpDir);
    fm.fleetConfig = {
      defaults: {},
      instances: {},
      channel: {
        type: "discord",
        bot_token_env: "BOT_TOKEN",
        access: { mode: "open", allowed_users: ["admin"], max_pending_codes: 2, code_expiry_minutes: 10 },
      },
    } as any;
    expect(fm.isFleetAdmin("admin", "discord")).toBe(true);
    expect(fm.isFleetAdmin("open-mode-user", "discord")).toBe(false);
  });

  it("allows ClassicBot /model for either a Classic admin or a fleet allowlisted admin", () => {
    writeFileSync(join(tmpDir, "classicBot.yaml"), "defaults:\n  admin_users: [classic-admin]\nchannels: {}\n");
    const fm = new FleetManager(tmpDir);
    fm.fleetConfig = {
      defaults: {},
      instances: {},
      channel: {
        type: "discord",
        bot_token_env: "BOT_TOKEN",
        access: { mode: "locked", allowed_users: ["fleet-admin"] },
      },
    } as any;
    const classicChannels = new ClassicChannelManager(tmpDir, fm.logger);
    classicChannels.setPrimaryAdapterId("discord");
    classicChannels.register("channel-1", "discord", "classic-test", "test", "owner");
    fm.classicChannels = classicChannels;

    expect((fm as any).isModelAdmin("fleet-admin", "channel-1", "discord")).toBe(true);
    expect((fm as any).isModelAdmin("classic-admin", "channel-1", "discord")).toBe(true);
    expect((fm as any).isModelAdmin("regular-user", "channel-1", "discord")).toBe(false);
  });

  it("denies /model before probing or applying when the user is not an admin", async () => {
    const fm = new FleetManager(tmpDir);
    vi.spyOn(fm as any, "resolveSlashTarget").mockReturnValue("worker");
    const getModelOptions = vi.spyOn(fm as any, "getModelOptions");
    const applyModel = vi.spyOn(fm, "applyModel");
    const respond = vi.fn().mockResolvedValue(undefined);

    await (fm as any).handleModelSlash({
      channelId: "topic-1",
      userId: "regular-user",
      options: {},
      respond,
    }, "discord");

    expect(respond.mock.calls[0][0]).toContain("Permission denied");
    expect(getModelOptions).not.toHaveBeenCalled();
    expect(applyModel).not.toHaveBeenCalled();
  });

  it("enforces Classic admin_users for Discord pause/wake", async () => {
    writeFileSync(join(tmpDir, "classicBot.yaml"), "defaults:\n  admin_users: [12345]\nchannels: {}\n");
    const fm = new FleetManager(tmpDir);
    const classicChannels = new ClassicChannelManager(tmpDir, fm.logger);
    classicChannels.setPrimaryAdapterId("discord");
    classicChannels.register("channel-1", "discord", "classic-test", "test", "owner");
    fm.classicChannels = classicChannels;
    const runPauseWake = vi.spyOn((fm as any).topicCommands, "runPauseWake").mockResolvedValue("paused");
    const deniedRespond = vi.fn().mockResolvedValue(undefined);

    await (fm as any).handlePauseWakeSlash({
      command: "pause", channelId: "channel-1", channelName: "test", userId: "regular", respond: deniedRespond,
    }, "discord");
    expect(runPauseWake).not.toHaveBeenCalled();
    expect(deniedRespond.mock.calls[0][0]).toContain("Permission denied");

    const adminRespond = vi.fn().mockResolvedValue(undefined);
    await (fm as any).handlePauseWakeSlash({
      command: "wake", channelId: "channel-1", channelName: "test", userId: "12345", respond: adminRespond,
    }, "discord");
    expect(runPauseWake).toHaveBeenCalledWith("classic-test", "wake");
    expect(adminRespond).toHaveBeenCalledWith("paused");
  });

  it("builds ClassicBot backend choices without deprecated or test-only backends", () => {
    const choices = getClassicBackendChoices();
    expect(choices.map(choice => choice.id)).toEqual(
      KNOWN_BACKENDS.filter(backend => backend !== "mock"),
    );
    // Grok is no longer marked experimental — Discord dropped the marker but
    // ClassicBot kept its own EXPERIMENTAL_BACKENDS set, so the two platforms
    // labelled the same backend differently.
    expect(choices.find(choice => choice.id === "grok")?.label).toBe("grok");
    expect(choices.some(choice => choice.id === "mock")).toBe(false);
  });

  it("marks backend menu labels from the published availability snapshot (#2072)", async () => {
    const originalPath = process.env.PATH;
    const binDir = join(tmpDir, "test-bin");
    mkdirSync(binDir);
    symlinkSync(execFileSync("which", ["which"], { encoding: "utf8" }).trim(), join(binDir, "which"));
    writeFileSync(join(binDir, "codex"), "#!/bin/sh\nexit 0\n");
    chmodSync(join(binDir, "codex"), 0o755);
    process.env.PATH = binDir;
    try {
      writeFileSync(join(tmpDir, "classicBot.yaml"), 'defaults:\n  admin_users: ["owner", "user-1"]\n');
      const fm = new FleetManager(tmpDir);
      // #2072: the menu reads the snapshot; these probes stand in for the host (no real CLI on this machine leaks in).
      (fm as any).availabilityProbes = { resolve: async (b: string) => (b === "codex" ? join(binDir, "codex") : null), version: async () => null, auth: async () => "unknown", signature: async () => null };
      await fm.backendAvailability.refresh();
      const classicChannels = new ClassicChannelManager(tmpDir, fm.logger);
      classicChannels.setPrimaryAdapterId("telegram");
      fm.classicChannels = classicChannels;
      const start = vi.spyOn(fm as any, "startClassicInstance").mockResolvedValue(undefined);
      const promptUser = vi.fn().mockResolvedValue("menu-1");
      const adapter = {
        id: "telegram",
        type: "telegram",
        promptUser,
        editMessageRemoveButtons: vi.fn().mockResolvedValue(undefined),
      } as any;

      fm.adapter = adapter;
      await (fm as any).beginClassicBackendSelection({
        command: "start",
        channelId: "12345",
        channelName: "test-room",
        userId: "owner",
        respond: vi.fn().mockResolvedValue(undefined),
      }, adapter);
      const choices = promptUser.mock.calls[0][2] as Array<{ id: string; label: string }>;
      expect(choices.find(choice => choice.id.endsWith(":codex"))?.label).toBe("✅ codex");
      expect(choices.find(choice => choice.id.endsWith(":claude-code"))?.label).toBe("❌ claude-code");

      const codex = choices.find(choice => choice.id.endsWith(":codex"))!;
      await (fm as any).handleClassicBackendSelection({
        callbackData: codex.id,
        chatId: "12345",
        messageId: "menu-1",
        userId: "owner",
      });
      expect(start).not.toHaveBeenCalled();
      const mode = promptUser.mock.calls.at(-1)![2] as Array<{ id: string }>;
      await (fm as any).handleClassicModeSelection({
        callbackData: mode.find(choice => choice.id.endsWith(":restricted"))!.id,
        chatId: "12345",
        messageId: "menu-1",
        userId: "owner",
      });
      expect(start).toHaveBeenCalledOnce();
      expect(classicChannels.get("12345", "telegram")?.backend).toBe("codex");
      expect(classicChannels.get("12345", "telegram")?.restrictedMode).toBe(true);
    } finally {
      process.env.PATH = originalPath;
    }
  });

  it("warns for a missing Discord slash-choice backend but still attempts startup", async () => {
    const originalPath = process.env.PATH;
    const binDir = join(tmpDir, "empty-test-bin");
    mkdirSync(binDir);
    symlinkSync(execFileSync("which", ["which"], { encoding: "utf8" }).trim(), join(binDir, "which"));
    process.env.PATH = binDir;
    try {
      writeFileSync(join(tmpDir, "classicBot.yaml"), 'defaults:\n  admin_users: ["owner", "user-1"]\n');
      const fm = new FleetManager(tmpDir);
      (fm as any).availabilityProbes = { resolve: async () => null, version: async () => null, auth: async () => "unknown", signature: async () => null };
      await fm.backendAvailability.refresh();
      const classicChannels = new ClassicChannelManager(tmpDir, fm.logger);
      classicChannels.setPrimaryAdapterId("discord");
      fm.classicChannels = classicChannels;
      const start = vi.spyOn(fm as any, "startClassicInstance").mockResolvedValue(undefined);
      const respond = vi.fn().mockResolvedValue(undefined);
      const respondButtons = vi.fn().mockResolvedValue("mode-1");
      const retireButtons = vi.fn().mockResolvedValue(undefined);

      fm.adapter = { id: "discord", type: "discord" } as any;
      await (fm as any).handleClassicStartSlash({
        command: "start",
        channelId: "channel-1",
        channelName: "test-room",
        guildId: "guild-1",
        userId: "owner",
        options: { backend: "opencode" },
        respond,
        respondButtons,
        retireButtons,
      }, "discord");

      expect(start).not.toHaveBeenCalled();
      expect(respondButtons.mock.calls[0][0]).toContain("opencode");
      expect(respondButtons.mock.calls[0][0]).toContain("curl -fsSL https://opencode.ai/install | bash");
      const restricted = (respondButtons.mock.calls[0][1] as Array<{ id: string }>).find(choice => choice.id.endsWith(":restricted"))!;
      await (fm as any).handleClassicModeSelection({
        callbackData: restricted.id,
        chatId: "channel-1",
        messageId: "mode-1",
        userId: "owner",
      });
      expect(start).toHaveBeenCalledWith(expect.any(String), "opencode", undefined, undefined, undefined);
      expect(retireButtons.mock.calls.at(-1)?.[0]).toContain("opencode");
    } finally {
      process.env.PATH = originalPath;
    }
  });

  it("rejects a stale Discord /start without backend immediately instead of opening the legacy selector", async () => {
    writeFileSync(join(tmpDir, "classicBot.yaml"), 'defaults:\n  admin_users: ["owner", "user-1"]\n');
    const fm = new FleetManager(tmpDir);
    const classicChannels = new ClassicChannelManager(tmpDir, fm.logger);
    classicChannels.setPrimaryAdapterId("discord");
    fm.classicChannels = classicChannels;
    const beginSelection = vi.spyOn(fm as any, "beginClassicBackendSelection");
    const start = vi.spyOn(fm as any, "startClassicInstance").mockResolvedValue(undefined);
    const respond = vi.fn().mockResolvedValue(undefined);

    await (fm as any).handleClassicStartSlash({
      command: "start",
      channelId: "channel-1",
      channelName: "test-room",
      guildId: "guild-1",
      userId: "owner",
      options: {},
      respond,
    }, "discord");

    expect(respond).toHaveBeenCalledTimes(1);
    expect(respond.mock.calls[0][0]).toContain("backend");
    expect(beginSelection).not.toHaveBeenCalled();
    expect(start).not.toHaveBeenCalled();
  });

  it("persists a directly selected ClassicBot backend before starting", async () => {
    writeFileSync(join(tmpDir, "classicBot.yaml"), 'defaults:\n  admin_users: ["owner", "user-1"]\n');
    const fm = new FleetManager(tmpDir);
    const classicChannels = new ClassicChannelManager(tmpDir, fm.logger);
    classicChannels.setPrimaryAdapterId("telegram");
    fm.classicChannels = classicChannels;
    const start = vi.spyOn(fm as any, "startClassicInstance").mockResolvedValue(undefined);

    await fm.handleClassicStart("12345", "test-room", "user-1", undefined, "telegram", "grok");

    expect(classicChannels.get("12345", "telegram")?.backend).toBe("grok");
    expect(start).toHaveBeenCalledWith(expect.any(String), "grok", undefined, undefined, undefined);
    expect(readFileSync(join(tmpDir, "classicBot.yaml"), "utf8")).toContain("backend: grok");
  });

  it("accepts a pending backend choice only from the user who issued /start", async () => {
    writeFileSync(join(tmpDir, "classicBot.yaml"), 'defaults:\n  admin_users: ["owner", "user-1"]\n');
    const fm = new FleetManager(tmpDir);
    const classicChannels = new ClassicChannelManager(tmpDir, fm.logger);
    classicChannels.setPrimaryAdapterId("telegram");
    fm.classicChannels = classicChannels;
    const start = vi.spyOn(fm as any, "startClassicInstance").mockResolvedValue(undefined);
    const promptUser = vi.fn().mockResolvedValue("menu-1");
    const editMessageRemoveButtons = vi.fn().mockResolvedValue(undefined);
    const adapter = { id: "telegram", type: "telegram", promptUser, editMessageRemoveButtons } as any;

    fm.adapter = adapter;
    await (fm as any).beginClassicBackendSelection({
      command: "start",
      channelId: "12345",
      channelName: "test-room",
      userId: "owner",
      respond: vi.fn().mockResolvedValue(undefined),
    }, adapter);
    const codex = promptUser.mock.calls[0][2].find((choice: { id: string }) => choice.id.endsWith(":codex"));

    await (fm as any).handleClassicBackendSelection({
      callbackData: codex.id,
      chatId: "12345",
      messageId: "menu-1",
      userId: "someone-else",
    });
    expect(start).not.toHaveBeenCalled();

    await (fm as any).handleClassicBackendSelection({
      callbackData: codex.id,
      chatId: "12345",
      messageId: "menu-1",
      userId: "owner",
    });
    expect(start).not.toHaveBeenCalled();
    expect(classicChannels.get("12345", "telegram")).toBeUndefined();
    const restricted = promptUser.mock.calls.at(-1)![2].find((choice: { id: string }) => choice.id.endsWith(":restricted"));
    await (fm as any).handleClassicModeSelection({
      callbackData: restricted.id,
      chatId: "12345",
      messageId: "menu-1",
      userId: "someone-else",
    });
    expect(start).not.toHaveBeenCalled();
    await (fm as any).handleClassicModeSelection({
      callbackData: restricted.id,
      chatId: "12345",
      messageId: "menu-1",
      userId: "owner",
    });
    expect(classicChannels.get("12345", "telegram")?.backend).toBe("codex");
    expect(classicChannels.get("12345", "telegram")?.restrictedMode).toBe(true);
    expect(start).toHaveBeenCalledOnce();
    expect(editMessageRemoveButtons).toHaveBeenCalledWith("12345", "menu-1", expect.any(String));
  });

  it("expires backend selection without starting a default backend", async () => {
    vi.useFakeTimers();
    try {
      writeFileSync(join(tmpDir, "classicBot.yaml"), 'defaults:\n  admin_users: ["owner", "user-1"]\n');
      const fm = new FleetManager(tmpDir);
      fm.fleetConfig = { defaults: { backend: "kiro-cli" }, instances: {} };
      const classicChannels = new ClassicChannelManager(tmpDir, fm.logger);
      classicChannels.setPrimaryAdapterId("telegram");
      fm.classicChannels = classicChannels;
      const start = vi.spyOn(fm as any, "startClassicInstance").mockResolvedValue(undefined);
      const adapter = {
        id: "telegram",
        type: "telegram",
        promptUser: vi.fn().mockResolvedValue("menu-1"),
        editMessageRemoveButtons: vi.fn().mockResolvedValue(undefined),
      } as any;

      fm.adapter = adapter;
      await (fm as any).beginClassicBackendSelection({
        command: "start",
        channelId: "12345",
        channelName: "test-room",
        userId: "owner",
        respond: vi.fn().mockResolvedValue(undefined),
      }, adapter);
      await vi.advanceTimersByTimeAsync(5 * 60_000 - 1);
      expect(adapter.editMessageRemoveButtons).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);

      expect(start).not.toHaveBeenCalled();
      expect(classicChannels.get("12345", "telegram")).toBeUndefined();
      expect(adapter.editMessageRemoveButtons).toHaveBeenCalledWith(
        "12345",
        "menu-1",
        expect.stringContaining("expired"),
        undefined,
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("wakes a paused instance before IPC delivery", async () => {
    const fm = new FleetManager(tmpDir);
    const order: string[] = [];
    vi.spyOn(fm.lifecycle, "isPaused").mockReturnValue(true);
    vi.spyOn(fm.lifecycle, "wake").mockImplementation(async () => { order.push("wake"); });
    fm.instanceIpcClients.set("test", {
      connected: true,
      // send() reports whether the write actually went out; a double that returns
      // nothing reads as a dropped message and the delivery waits for a reconnect.
      send: () => { order.push("send"); return true; },
    } as any);

    await fm.deliverToInstance("test", { type: "fleet_inbound", content: "hello" });
    expect(order).toEqual(["wake", "send"]);
  });

  it("reports wake failure without delivering", async () => {
    const fm = new FleetManager(tmpDir);
    const send = vi.fn().mockReturnValue(true);
    vi.spyOn(fm.lifecycle, "isPaused").mockReturnValue(true);
    vi.spyOn(fm.lifecycle, "wake").mockRejectedValue(new Error("wake ready timeout"));
    fm.instanceIpcClients.set("test", { connected: true, send } as any);

    await expect(fm.deliverToInstance("test", { type: "fleet_inbound" })).rejects.toThrow("wake ready timeout");
    expect(send).not.toHaveBeenCalled();
  });

  it("holds cross-instance delivery while working and releases it on idle", async () => {
    const fm = new FleetManager(tmpDir);
    const send = vi.fn().mockReturnValue(true);
    fm.instanceIpcClients.set("test", { connected: true, send } as any);
    (fm as any).cacheInstanceExecutionState("test", {
      state: "working", observedAt: 1_000, stateChangedAt: 1_000,
    });

    const delivery = fm.deliverToInstance("test", {
      type: "fleet_inbound",
      content: "agent message",
      meta: { from_instance: "sender" },
    }, { idleTimeoutMs: 5_000 });
    await Promise.resolve();
    expect(send.mock.calls.some(([msg]) => msg.type === "fleet_inbound")).toBe(false);

    (fm as any).cacheInstanceExecutionState("test", {
      state: "idle", observedAt: 2_000, stateChangedAt: 2_000,
    });
    await delivery;
    expect(send.mock.calls.filter(([msg]) => msg.type === "fleet_inbound")).toHaveLength(1);
  });

  it("cancel drops idle-gated work but preserves user input arriving afterwards", async () => {
    const fm = new FleetManager(tmpDir);
    const send = vi.fn().mockReturnValue(true);
    const clearPendingDeliveries = vi.fn();
    const sendEscape = vi.fn().mockResolvedValue(undefined);
    fm.instanceIpcClients.set("test", { connected: true, send } as any);
    fm.lifecycle.daemons.set("test", { clearPendingDeliveries, sendEscape } as any);
    (fm as any).cacheInstanceExecutionState("test", {
      state: "working", observedAt: 1_000, stateChangedAt: 1_000,
    });

    const pending = fm.deliverToInstance("test", {
      type: "fleet_inbound",
      content: "queued cross-instance work",
      meta: { from_instance: "sender" },
    }, { idleTimeoutMs: 5_000 });
    await Promise.resolve();

    expect(fm.cancelInstance("test")).toBe(true);
    await pending;
    expect(clearPendingDeliveries).toHaveBeenCalledWith(1);
    expect(sendEscape).toHaveBeenCalledOnce();
    expect(send.mock.calls.some(([msg]) => msg.type === "fleet_inbound")).toBe(false);

    await fm.deliverToInstance("test", {
      type: "fleet_inbound",
      content: "new user input",
      meta: { user: "han" },
    });
    expect(send).toHaveBeenCalledWith(expect.objectContaining({
      type: "fleet_inbound",
      content: "new user input",
      delivery_epoch: 1,
    }));
  });

  it("delivers user inbound immediately even while the instance is working", async () => {
    const fm = new FleetManager(tmpDir);
    const send = vi.fn().mockReturnValue(true);
    fm.instanceIpcClients.set("test", { connected: true, send } as any);
    (fm as any).cacheInstanceExecutionState("test", {
      state: "working", observedAt: 1_000, stateChangedAt: 1_000,
    });

    await fm.deliverToInstance("test", {
      type: "fleet_inbound", content: "user message", meta: { user: "han" },
    });

    expect(send).toHaveBeenCalledOnce();
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ content: "user message" }));
  });

  it("forces cross-instance delivery after the idle timeout", async () => {
    vi.useFakeTimers();
    try {
      const fm = new FleetManager(tmpDir);
      const send = vi.fn().mockReturnValue(true);
      fm.instanceIpcClients.set("test", { connected: true, send } as any);
      (fm as any).cacheInstanceExecutionState("test", {
        state: "working", observedAt: 1_000, stateChangedAt: 1_000,
      });

      const delivery = fm.deliverToInstance("test", {
        type: "fleet_inbound", content: "forced", meta: { from_instance: "sender" },
      }, { idleTimeoutMs: 60_000 });
      await vi.advanceTimersByTimeAsync(60_000);
      await delivery;

      expect(send.mock.calls.filter(([msg]) => msg.type === "fleet_inbound")).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("serializes cross-instance messages until a fresh idle observation", async () => {
    const fm = new FleetManager(tmpDir);
    const delivered: string[] = [];
    fm.instanceIpcClients.set("test", {
      connected: true,
      send: (msg: Record<string, unknown>) => {
        if (msg.type === "fleet_inbound") delivered.push(String(msg.content));
        return true;
      },
    } as any);
    (fm as any).cacheInstanceExecutionState("test", {
      state: "idle", observedAt: 1_000, stateChangedAt: 1_000,
    });

    const first = fm.deliverToInstance("test", {
      type: "fleet_inbound", content: "first", meta: { from_instance: "a" },
    }, { idleTimeoutMs: 5_000 });
    const second = fm.deliverToInstance("test", {
      type: "fleet_inbound", content: "second", meta: { from_instance: "b" },
    }, { idleTimeoutMs: 5_000 });

    await first;
    await Promise.resolve();
    expect(delivered).toEqual(["first"]);

    const nextIdleAt = Date.now() + 10;
    (fm as any).cacheInstanceExecutionState("test", {
      state: "working", observedAt: nextIdleAt - 1, stateChangedAt: nextIdleAt - 1,
    });
    (fm as any).cacheInstanceExecutionState("test", {
      state: "idle", observedAt: nextIdleAt, stateChangedAt: nextIdleAt,
    });
    await second;

    expect(delivered).toEqual(["first", "second"]);
  });

  it("builds routing table from config", () => {
    const fm = new FleetManager(tmpDir);
    const configPath = join(tmpDir, "fleet.yaml");
    writeFileSync(configPath, `
channel:
  type: telegram
  mode: topic
  bot_token_env: BOT
  group_id: -100
  access:
    mode: locked
    allowed_users: [1]
instances:
  proj-a:
    working_directory: /tmp/a
    topic_id: 42
  proj-b:
    working_directory: /tmp/b
    topic_id: 87
  proj-c:
    working_directory: /tmp/c
`);
    fm.loadConfig(configPath);
    const table = fm.buildRoutingTable();
    expect(table.get("42")).toEqual({ kind: "instance", name: "proj-a" });
    expect(table.get("87")).toEqual({ kind: "instance", name: "proj-b" });
    expect(table.size).toBe(2); // proj-c has no topic_id
  });

  it("marks the General topic as non-probeable in the routing table", () => {
    const fm = new FleetManager(tmpDir);
    const configPath = join(tmpDir, "fleet.yaml");
    writeFileSync(configPath, `
channel:
  type: telegram
  mode: topic
  bot_token_env: BOT
  group_id: -100
  access:
    mode: locked
    allowed_users: [1]
instances:
  general:
    working_directory: /tmp/general
    topic_id: 1
    general_topic: true
`);
    fm.loadConfig(configPath);
    const table = fm.buildRoutingTable();
    expect(table.get("1")).toEqual({ kind: "general", name: "general" });
  });

  it("createForumTopic delegates to adapter.createTopic", async () => {
    const fm = new FleetManager(tmpDir);

    // No adapter set — should throw
    await expect(fm.createForumTopic("my-topic")).rejects.toThrow("Adapter does not support topic creation");

    // Set a mock adapter with createTopic
    fm.adapter = {
      createTopic: async (name: string) => {
        expect(name).toBe("my-topic");
        return 999;
      },
    } as any;

    const threadId = await fm.createForumTopic("my-topic");
    expect(threadId).toBe(999);
  });

  it("does not default replies to thread 1 for the General instance", () => {
    const threadId = resolveReplyThreadId(undefined, {
      working_directory: "/tmp/general",
      topic_id: 1,
      general_topic: true,
      restart_policy: { max_retries: 1, backoff: "linear", reset_after: 1 },
      // threshold_percentage / max_idle_wait_ms / completion_timeout_ms were
      // removed from InstanceConfig; nothing in src/ reads them any more.
      context_guardian: {
        grace_period_ms: 600_000,
        max_age_hours: 8,
      },
      log_level: "info",
    });
    expect(threadId).toBeUndefined();
  });

  it("defaults replies to the instance topic for normal instances", () => {
    const threadId = resolveReplyThreadId(undefined, {
      working_directory: "/tmp/proj",
      topic_id: 42,
      restart_policy: { max_retries: 1, backoff: "linear", reset_after: 1 },
      // threshold_percentage / max_idle_wait_ms / completion_timeout_ms were
      // removed from InstanceConfig; nothing in src/ reads them any more.
      context_guardian: {
        grace_period_ms: 600_000,
        max_age_hours: 8,
      },
      log_level: "info",
    });
    expect(threadId).toBe("42");
  });

  it("resolves threadId from sender's topic_id when sender is a fleet instance", () => {
    // Simulates: senderSessionName = "kiro-dev-leader" exists in fleetConfig
    // Should use kiro-dev-leader's topic_id (99), not IPC owner's (42)
    const fleetInstances: Record<string, any> = {
      codex: { topic_id: 42, working_directory: "/tmp/codex" },
      "kiro-dev-leader": { topic_id: 99, working_directory: "/tmp/kiro" },
    };
    const senderSessionName = "kiro-dev-leader";
    const instanceName = "codex"; // IPC channel owner

    const senderInstanceName = senderSessionName && fleetInstances[senderSessionName]
      ? senderSessionName : null;
    const routingConfig = senderInstanceName
      ? fleetInstances[senderInstanceName]
      : (senderSessionName ? undefined : fleetInstances[instanceName]);
    const threadId = resolveReplyThreadId(undefined, routingConfig);

    expect(threadId).toBe("99");
  });

  it("falls back to general topic when sender is not in fleetConfig", () => {
    // Simulates: senderSessionName = "unknown-session" not in fleetConfig
    // Should return undefined (general topic), NOT IPC owner's topic_id
    const fleetInstances: Record<string, any> = {
      codex: { topic_id: 42, working_directory: "/tmp/codex" },
    };
    const senderSessionName = "unknown-session";
    const instanceName = "codex";

    const senderInstanceName = senderSessionName && fleetInstances[senderSessionName]
      ? senderSessionName : null;
    const routingConfig = senderInstanceName
      ? fleetInstances[senderInstanceName]
      : (senderSessionName ? undefined : fleetInstances[instanceName]);
    const threadId = resolveReplyThreadId(undefined, routingConfig);

    expect(threadId).toBeUndefined();
  });

  it("uses IPC owner's topic_id when no senderSessionName", () => {
    // Simulates: no external session, normal instance outbound
    const fleetInstances: Record<string, any> = {
      codex: { topic_id: 42, working_directory: "/tmp/codex" },
    };
    const senderSessionName = undefined;
    const instanceName = "codex";

    const senderInstanceName = senderSessionName && fleetInstances[senderSessionName as string]
      ? senderSessionName : null;
    const routingConfig = senderInstanceName
      ? fleetInstances[senderInstanceName]
      : (senderSessionName ? undefined : fleetInstances[instanceName]);
    const threadId = resolveReplyThreadId(undefined, routingConfig);

    expect(threadId).toBe("42");
  });

  it("saveFleetConfig preserves all optional user-configured fields", () => {
    const fm = new FleetManager(tmpDir);
    const configPath = join(tmpDir, "fleet.yaml");
    writeFileSync(configPath, `
channel:
  type: telegram
  mode: topic
  bot_token_env: BOT
  group_id: -100
  access:
    mode: locked
    allowed_users: [1]
instances:
  my-proj:
    working_directory: /tmp/my-proj
    topic_id: 10
    description: "A test instance"
    tags: [code-reviewer, researcher]
    model: claude-opus-4-6
    model_failover: [sonnet]
    worktree_source: /tmp/source-repo
    backend: claude-code
    skipPermissions: true
    lightweight: true
    memory_directory: /tmp/memory
`);
    fm.loadConfig(configPath);
    fm.saveFleetConfig();

    const saved = yaml.load(readFileSync(configPath, "utf8")) as Record<string, unknown>;
    const inst = (saved.instances as Record<string, unknown>)["my-proj"] as Record<string, unknown>;

    expect(inst.description).toBe("A test instance");
    expect(inst.tags).toEqual(["code-reviewer", "researcher"]);
    expect(inst.model).toBe("claude-opus-4-6");
    expect(inst.model_failover).toEqual(["sonnet"]);
    expect(inst.worktree_source).toBe("/tmp/source-repo");
    expect(inst.backend).toBe("claude-code");
    expect(inst.skipPermissions).toBe(true);
    expect(inst.lightweight).toBe(true);
    expect(inst.memory_directory).toBe("/tmp/memory");
    // Core fields still present
    expect(inst.working_directory).toBe("/tmp/my-proj");
    expect(inst.topic_id).toBe(10);
  });

  it("losslessly patches a changed setting and preserves comments and unknown fields", () => {
    const fm = new FleetManager(tmpDir);
    const configPath = join(tmpDir, "fleet.yaml");
    writeFileSync(configPath, `# fleet header
defaults:
  model: fallback-model
instances:
  my-proj:
    working_directory: /tmp/my-proj
    model: old-model # model comment
    auto_pause_after: 10 # keep this override
    future_option: enabled
`);

    fm.loadConfig(configPath);
    fm.fleetConfig!.instances["my-proj"].model = "new-model";
    fm.saveFleetConfig();

    const text = readFileSync(configPath, "utf8");
    expect(text).toContain("# fleet header");
    expect(text).toContain("# keep this override");
    expect(text).toContain("# model comment");
    const saved = yaml.load(text) as any;
    expect(saved.instances["my-proj"].auto_pause_after).toBe(10);
    expect(saved.instances["my-proj"].future_option).toBe("enabled");
    expect(saved.instances["my-proj"].model).toBe("new-model");

    const reloaded = new FleetManager(tmpDir);
    reloaded.loadConfig(configPath);
    expect(reloaded.fleetConfig!.instances["my-proj"].auto_pause_after).toBe(10);
    expect(reloaded.fleetConfig!.instances["my-proj"].model).toBe("new-model");
  });

  it("shows and marks the effective current model in Discord's /model menu", async () => {
    const fm = new FleetManager(tmpDir);
    fm.adapter = { id: "discord", type: "discord" } as any;
    fm.fleetConfig = {
      defaults: { model: "claude-sonnet-4-6" },
      instances: { worker: instance({ working_directory: "/tmp/worker" }) },
    };
    vi.spyOn(fm, "isFleetAdmin").mockReturnValue(true);
    vi.spyOn(fm as any, "resolveSlashTarget").mockReturnValue("worker");
    vi.spyOn(fm as any, "getModelOptions").mockResolvedValue([
      { id: "claude-sonnet-4-6", label: "Sonnet 4.6" },
      { id: "claude-opus-4-6", label: "Opus 4.6" },
    ]);
    const respondChoices = vi.fn().mockResolvedValue("message-id");

    await (fm as any).handleModelSlash({
      channelId: "topic-1",
      userId: "admin",
      options: {},
      respond: vi.fn().mockResolvedValue(undefined),
      respondChoices,
    }, "discord");

    expect(respondChoices).toHaveBeenCalledWith(
      "Current model: **claude-sonnet-4-6**\nSelect a new model:",
      expect.arrayContaining([
        expect.objectContaining({ label: "✓ Sonnet 4.6" }),
        expect.objectContaining({ label: "Opus 4.6" }),
      ]),
    );
  });

  it("shows and marks the current model in Telegram's /model menu", async () => {
    const fm = new FleetManager(tmpDir);
    fm.fleetConfig = {
      defaults: {},
      instances: { worker: instance({ working_directory: "/tmp/worker", model: "gpt-5.6" }) },
    };
    vi.spyOn(fm as any, "getModelOptions").mockResolvedValue([
      { id: "gpt-5.6", label: "GPT-5.6" },
      { id: "gpt-5.4", label: "GPT-5.4" },
    ]);
    const promptUser = vi.fn().mockResolvedValue("message-id");
    const adapter = {
      id: "telegram",
      type: "telegram",
      promptUser,
      sendText: vi.fn().mockResolvedValue({ messageId: "message-id" }),
    } as any;

    expect(await fm.promptModelMenu("worker", "admin", "topic-1", adapter, "chat-1", "topic-1")).toBeNull();
    expect(promptUser).toHaveBeenCalledWith(
      "chat-1",
      "Current model: gpt-5.6\nSelect a new model:",
      expect.arrayContaining([
        expect.objectContaining({ label: "✓ GPT-5.6" }),
        expect.objectContaining({ label: "GPT-5.4" }),
      ]),
      { threadId: "topic-1" },
    );
  });

  it("removes Telegram's /model keyboard and reuses its message for progress", async () => {
    const fm = new FleetManager(tmpDir);
    fm.fleetConfig = {
      // "admin" is a fleet admin of the telegram adapter: the click re-checks it (#754 audit).
      channel: { type: "telegram", group_id: "chat-1", access: { mode: "locked", allowed_users: ["admin"] } },
      defaults: {},
      instances: { worker: instance({ working_directory: "/tmp/worker", model: "gpt-5.6", topic_id: "topic-1" }) },
    } as any;
    vi.spyOn(fm as any, "getModelOptions").mockResolvedValue([
      { id: "gpt-5.6", label: "GPT-5.6" },
      { id: "gpt-5.4", label: "GPT-5.4" },
    ]);
    vi.spyOn(fm, "applyModel").mockResolvedValue("✅ Done");
    const promptUser = vi.fn().mockResolvedValue("menu-message");
    const editMessageRemoveButtons = vi.fn().mockResolvedValue(undefined);
    const editMessage = vi.fn().mockResolvedValue(undefined);
    const sendText = vi.fn().mockResolvedValue({ messageId: "fallback-progress" });
    const adapter = {
      promptUser,
      editMessageRemoveButtons,
      editMessage,
      sendText,
    } as any;

    await fm.promptModelMenu("worker", "admin", "topic-1", adapter, "chat-1", "topic-1", "telegram");
    const choice = promptUser.mock.calls[0][2].find(
      (item: { id: string }) => item.id.endsWith(":gpt-5.4"),
    );
    await (fm as any).handleModelSelection({
      callbackData: choice.id,
      chatId: "chat-1",
      threadId: "topic-1",
      messageId: "menu-message",
      userId: "admin",
    }, "telegram");

    expect(editMessageRemoveButtons).toHaveBeenCalledWith(
      "chat-1",
      "menu-message",
      "⏳ Switching worker to `gpt-5.4`…",
      "topic-1",
    );
    await vi.waitFor(() => expect(editMessage).toHaveBeenCalledWith(
      "chat-1",
      "menu-message",
      "✅ Done",
      "topic-1",
    ));
    expect(sendText).not.toHaveBeenCalled();
  });

  // Classic-channel model precedence moved to tests/model-resolve.test.ts, which
  // covers the whole resolveInstanceModel() chain against a real FleetManager.

  it("strips non-identity overrides equal to inherited defaults and keeps effective values", () => {
    const fm = new FleetManager(tmpDir);
    const configPath = join(tmpDir, "fleet.yaml");
    writeFileSync(configPath, `defaults:
  auto_pause_after: 30
  hang_detector:
    enabled: true
    timeout_minutes: 15
  tool_set: full
  log_level: info
instances:
  worker:
    working_directory: /tmp/worker
`);
    fm.loadConfig(configPath);

    fm.saveFleetConfig([
      { path: ["instances", "worker", "auto_pause_after"], value: 30 },
      { path: ["instances", "worker", "hang_detector", "timeout_minutes"], value: 15 },
      { path: ["instances", "worker", "tool_set"], value: "full" },
      { path: ["instances", "worker", "log_level"], value: "info" },
    ]);

    const saved = yaml.load(readFileSync(configPath, "utf8")) as any;
    expect(saved.instances.worker.auto_pause_after).toBeUndefined();
    expect(saved.instances.worker.hang_detector).toBeUndefined();
    expect(saved.instances.worker.tool_set).toBeUndefined();
    expect(saved.instances.worker.log_level).toBeUndefined();
    expect(readFileSync(`${configPath}.bak`, "utf8")).toContain("working_directory: /tmp/worker");

    const reloaded = new FleetManager(tmpDir);
    reloaded.loadConfig(configPath);
    expect(reloaded.fleetConfig!.instances.worker.auto_pause_after).toBe(30);
    expect(reloaded.fleetConfig!.instances.worker.hang_detector?.timeout_minutes).toBe(15);
    expect(reloaded.fleetConfig!.instances.worker.tool_set).toBe("full");
    expect(reloaded.fleetConfig!.instances.worker.log_level).toBe("info");
  });

  it("treats removal of an inherited nested override as an idempotent YAML patch", () => {
    const fm = new FleetManager(tmpDir);
    const configPath = join(tmpDir, "fleet.yaml");
    writeFileSync(configPath, `defaults:
  hang_detector:
    enabled: true
    timeout_minutes: 15
instances:
  worker:
    working_directory: /tmp/worker
    model: gpt-5.6-sol
`);
    fm.loadConfig(configPath);

    // Settings sends this removal when the instance inherits the timeout. The
    // raw instance has no hang_detector mapping, even though effective config
    // does; yaml.deleteIn used to throw "Expected YAML collection" here.
    expect(() => fm.saveFleetConfig([
      { path: ["instances", "worker", "hang_detector", "timeout_minutes"], value: null, remove: true },
    ])).not.toThrow();

    const saved = yaml.load(readFileSync(configPath, "utf8")) as any;
    expect(saved.defaults.hang_detector.timeout_minutes).toBe(15);
    expect(saved.instances.worker.hang_detector).toBeUndefined();

    // A later /model write must still work after the no-op nested removal.
    fm.fleetConfig!.instances.worker.model = "gpt-5.6-luna";
    expect(() => fm.saveFleetConfig()).not.toThrow();
    const switched = yaml.load(readFileSync(configPath, "utf8")) as any;
    expect(switched.instances.worker.model).toBe("gpt-5.6-luna");
  });

  it("keeps a legacy channel in its original shape when patching access", () => {
    const fm = new FleetManager(tmpDir);
    const configPath = join(tmpDir, "fleet.yaml");
    writeFileSync(configPath, `channel:
  type: telegram
  mode: topic
  bot_token_env: BOT
  custom_adapter_option: keep-me
  access:
    mode: locked
    allowed_users: [1]
instances: {}
`);
    fm.loadConfig(configPath);
    fm.fleetConfig!.channel!.access.allowed_users.push(2);
    fm.saveFleetConfig();

    const saved = yaml.load(readFileSync(configPath, "utf8")) as any;
    expect(saved.channels).toBeUndefined();
    expect(saved.channel.access.allowed_users).toEqual([1, 2]);
    expect(saved.channel.custom_adapter_option).toBe("keep-me");
  });

  it("#1056: a Settings channels replace on a legacy channel writes the whole connection, never a bare channels[0]", () => {
    const fm = new FleetManager(tmpDir);
    const configPath = join(tmpDir, "fleet.yaml");
    writeFileSync(configPath, `channel:
  type: discord
  bot_token_env: BOT
  group_id: "123456789012345678"
  custom_adapter_option: keep-me
  access:
    mode: locked
    allowed_users: [1]
instances: {}
`);
    fm.loadConfig(configPath);
    // What PUT /api/settings/fleet/channels does (settings-api.ts): the current connection plus its status emojis.
    const cfg = fm.fleetConfig!;
    cfg.channels = (cfg.channels ?? []).map(ch => ({ ...ch, options: { ...(ch.options ?? {}), status_emojis: { delivered: "✅" } } }));
    delete (cfg as { channel?: unknown }).channel;
    fm.saveFleetConfig();

    const saved = yaml.load(readFileSync(configPath, "utf8")) as any;
    expect(saved.channel, "migrated to channels").toBeUndefined();
    expect(saved.channels).toHaveLength(1);
    expect(saved.channels[0]).toMatchObject({
      type: "discord", bot_token_env: "BOT", group_id: "123456789012345678", custom_adapter_option: "keep-me",
      access: { mode: "locked", allowed_users: [1] }, options: { status_emojis: { delivered: "✅" } },
    });
    const reloaded = new FleetManager(tmpDir);
    reloaded.loadConfig(configPath);
    expect(validateFleetConfig(reloaded.fleetConfig!).errors).toEqual([]);
  });

  it("#1056 review: the migration moves the connection as it is in the file now — a concurrent edit and an unknown key survive", () => {
    const fm = new FleetManager(tmpDir);
    const configPath = join(tmpDir, "fleet.yaml");
    const original = `channel:
  type: discord
  bot_token_env: BOT
  group_id: "123456789012345678"
  custom_adapter_option: keep-me
  access:
    mode: locked
    allowed_users: [1]
instances: {}
`;
    writeFileSync(configPath, original);
    fm.loadConfig(configPath);
    const cfg = fm.fleetConfig!;
    cfg.channels = (cfg.channels ?? []).map(ch => ({ ...ch, options: { ...(ch.options ?? {}), status_emojis: { delivered: "✅" } } }));
    delete (cfg as { channel?: unknown }).channel;
    // Before the save: someone edits the raw connection (a known field, an unknown option, a new key).
    writeFileSync(configPath, original
      .replace("allowed_users: [1]", "allowed_users: [1, 2]")
      .replace("custom_adapter_option: keep-me", "custom_adapter_option: changed-by-hand\n  added_by_hand: yes"));
    fm.saveFleetConfig();

    const saved = yaml.load(readFileSync(configPath, "utf8")) as any;
    expect(saved.channel).toBeUndefined();
    expect(saved.channels).toHaveLength(1);
    expect(saved.channels[0]?.access?.allowed_users, "the concurrent known-field edit").toEqual([1, 2]);
    expect([saved.channels[0]?.custom_adapter_option, saved.channels[0]?.added_by_hand], "the unknown option and the new key").toEqual(["changed-by-hand", "yes"]);
    expect(saved.channels[0]?.options, "this save's own change").toEqual({ status_emojis: { delivered: "✅" } });
    expect([saved.channels[0]?.id, saved.channels[0]?.mode], "no normalized defaults written").toEqual([undefined, undefined]);
  });

  it("#1056 review control: with channels already in the file the same sequence keeps the same leaves", () => {
    const fm = new FleetManager(tmpDir);
    const configPath = join(tmpDir, "fleet.yaml");
    const original = `channels:
  - type: discord
    bot_token_env: BOT
    custom_adapter_option: keep-me
    access:
      mode: locked
      allowed_users: [1]
instances: {}
`;
    writeFileSync(configPath, original);
    fm.loadConfig(configPath);
    const cfg = fm.fleetConfig!;
    cfg.channels = (cfg.channels ?? []).map(ch => ({ ...ch, options: { ...(ch.options ?? {}), status_emojis: { delivered: "✅" } } }));
    delete (cfg as { channel?: unknown }).channel;
    writeFileSync(configPath, original.replace("allowed_users: [1]", "allowed_users: [1, 2]").replace("custom_adapter_option: keep-me", "custom_adapter_option: changed-by-hand"));
    fm.saveFleetConfig();
    const saved = yaml.load(readFileSync(configPath, "utf8")) as any;
    expect([saved.channels[0].access.allowed_users, saved.channels[0].custom_adapter_option, saved.channels[0].options])
      .toEqual([[1, 2], "changed-by-hand", { status_emojis: { delivered: "✅" } }]);
  });
});

describe("TopicCommands", () => {
  it("handleGeneralCommand returns false for non-commands", async () => {
    const adapter = { sendText: vi.fn() };
    const tc = new TopicCommands({ adapter } as any);
    const result = await tc.handleGeneralCommand({ text: "hello", chatId: "1", messageId: "1", username: "u", userId: "1", timestamp: new Date() } as any);
    expect(result).toBe(false);
  });

  it("ignores topic deletion for the General instance", async () => {
    const logger = { debug: vi.fn(), info: vi.fn() };
    const removeInstance = vi.fn();
    const quarantineMissingTopic = vi.fn();
    const tc = new TopicCommands({
      logger,
      removeInstance,
      quarantineMissingTopic,
      routingTable: new Map([["1", { kind: "general", name: "general" }]]),
      fleetConfig: {
        defaults: {},
        instances: {
          general: {
            working_directory: "/tmp/general",
            topic_id: 1,
            general_topic: true,
            restart_policy: { max_retries: 1, backoff: "linear", reset_after: 1 },
            context_guardian: {
              threshold_percentage: 60,
              max_idle_wait_ms: 300_000,
              completion_timeout_ms: 60_000,
              grace_period_ms: 600_000,
              max_age_hours: 8,
            },
            memory: { auto_summarize: true, watch_memory_dir: true, backup_to_sqlite: true },
            log_level: "info",
          },
        },
      },
    } as any);

    await tc.handleTopicDeleted("1");

    expect(removeInstance).not.toHaveBeenCalled();
    expect(quarantineMissingTopic).not.toHaveBeenCalled();
    expect(logger.info).not.toHaveBeenCalled();
    expect(logger.debug).toHaveBeenCalled();
  });
});

describe("getUiStatus model/effort/context wiring (B4)", () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = join(tmpdir(), `ccd-fleet-b4-${Date.now()}`);
    mkdirSync(tmpDir, { recursive: true });
  });

  afterEach(() => {
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it("returns model_source='live' when Claude statusline reports a model", () => {
    const fm = new FleetManager(tmpDir);
    fm.fleetConfig = {
      defaults: { backend: "claude-code", model: "sonnet" },
      instances: {
        "claude-inst": { working_directory: "/tmp", model: "opus" },
      },
    } as any;
    mkdirSync(join(tmpDir, "instances/claude-inst"), { recursive: true });
    // Simulate statusline with model
    const statusline = {
      model: { display_name: "claude-4.5-opus", name: "claude-opus-4-5" },
    };
    writeFileSync(
      join(tmpDir, "instances/claude-inst/statusline.json"),
      JSON.stringify(statusline),
    );

    const ui = fm.getUiStatus() as {
      instances: Array<{ name: string; model: string; model_source: string }>;
    };
    const inst = ui.instances.find(i => i.name === "claude-inst");
    // When statusline has model, we use "live" not "instance"
    expect(inst?.model).toBe("claude-4.5-opus");
    expect(inst?.model_source).toBe("live");
  });

  it("returns model_source='instance' when no statusline and instance has model", () => {
    const fm = new FleetManager(tmpDir);
    fm.fleetConfig = {
      defaults: { backend: "kiro-cli", model: "sonnet" },
      instances: {
        "kiro-inst": { working_directory: "/tmp", model: "claude-opus-4-5" },
      },
    } as any;
    mkdirSync(join(tmpDir, "instances/kiro-inst"), { recursive: true });

    const ui = fm.getUiStatus() as {
      instances: Array<{ name: string; model: string; model_source: string }>;
    };
    const inst = ui.instances.find(i => i.name === "kiro-inst");
    expect(inst?.model).toBe("claude-opus-4-5");
    expect(inst?.model_source).toBe("instance");
  });

  it("returns model_source='fleet-default' when instance inherits from defaults", () => {
    const fm = new FleetManager(tmpDir);
    fm.fleetConfig = {
      defaults: { backend: "kiro-cli", model: "claude-sonnet-4-5" },
      instances: {
        "no-model": { working_directory: "/tmp" },
      },
    } as any;
    mkdirSync(join(tmpDir, "instances/no-model"), { recursive: true });

    const ui = fm.getUiStatus() as {
      instances: Array<{ name: string; model: string; model_source: string }>;
    };
    const inst = ui.instances.find(i => i.name === "no-model");
    expect(inst?.model).toBe("claude-sonnet-4-5");
    expect(inst?.model_source).toBe("fleet-default");
  });

  it("returns effort_source='instance' for instance-level effort override", () => {
    const fm = new FleetManager(tmpDir);
    fm.fleetConfig = {
      defaults: { backend: "claude-code", effort: "high" },
      instances: {
        "effort-max": { working_directory: "/tmp", effort: "max" },
      },
    } as any;
    mkdirSync(join(tmpDir, "instances/effort-max"), { recursive: true });

    const ui = fm.getUiStatus() as {
      instances: Array<{ name: string; effort: string | null; effort_source: string | null }>;
    };
    const inst = ui.instances.find(i => i.name === "effort-max");
    expect(inst?.effort).toBe("max");
    expect(inst?.effort_source).toBe("instance");
  });

  it("returns effort_source='fleet-default' when instance inherits effort from defaults", () => {
    const fm = new FleetManager(tmpDir);
    fm.fleetConfig = {
      defaults: { backend: "claude-code", effort: "high" },
      instances: {
        "inherit-effort": { working_directory: "/tmp" },
      },
    } as any;
    mkdirSync(join(tmpDir, "instances/inherit-effort"), { recursive: true });

    const ui = fm.getUiStatus() as {
      instances: Array<{ name: string; effort: string | null; effort_source: string | null }>;
    };
    const inst = ui.instances.find(i => i.name === "inherit-effort");
    expect(inst?.effort).toBe("high");
    expect(inst?.effort_source).toBe("fleet-default");
  });

  it("returns null effort for unsupported backends (opencode)", () => {
    const fm = new FleetManager(tmpDir);
    fm.fleetConfig = {
      defaults: { effort: "high" },
      instances: {
        "opencode-inst": { working_directory: "/tmp", backend: "opencode" },
      },
    } as any;
    mkdirSync(join(tmpDir, "instances/opencode-inst"), { recursive: true });

    const ui = fm.getUiStatus() as {
      instances: Array<{ name: string; effort: string | null; effort_source: string | null }>;
    };
    const inst = ui.instances.find(i => i.name === "opencode-inst");
    expect(inst?.effort).toBeNull();
    expect(inst?.effort_source).toBeNull();
  });

  it("returns null effort for antigravity backend", () => {
    const fm = new FleetManager(tmpDir);
    fm.fleetConfig = {
      defaults: { effort: "high" },
      instances: {
        "agy-inst": { working_directory: "/tmp", backend: "antigravity" },
      },
    } as any;
    mkdirSync(join(tmpDir, "instances/agy-inst"), { recursive: true });

    const ui = fm.getUiStatus() as {
      instances: Array<{ name: string; effort: string | null; effort_source: string | null }>;
    };
    const inst = ui.instances.find(i => i.name === "agy-inst");
    expect(inst?.effort).toBeNull();
    expect(inst?.effort_source).toBeNull();
  });

  it("returns context_pct=null when statusline is missing", () => {
    const fm = new FleetManager(tmpDir);
    fm.fleetConfig = {
      defaults: { backend: "kiro-cli" },
      instances: {
        "no-ctx": { working_directory: "/tmp" },
      },
    } as any;
    mkdirSync(join(tmpDir, "instances/no-ctx"), { recursive: true });

    const ui = fm.getUiStatus() as {
      instances: Array<{ name: string; context_pct: number | null }>;
    };
    const inst = ui.instances.find(i => i.name === "no-ctx");
    expect(inst?.context_pct).toBeNull();
  });

  it("returns context_pct from Claude statusline when available", () => {
    const fm = new FleetManager(tmpDir);
    fm.fleetConfig = {
      defaults: { backend: "claude-code" },
      instances: {
        "has-ctx": { working_directory: "/tmp" },
      },
    } as any;
    mkdirSync(join(tmpDir, "instances/has-ctx"), { recursive: true });
    writeFileSync(
      join(tmpDir, "instances/has-ctx/statusline.json"),
      JSON.stringify({ context_window: { used_percentage: 42 } }),
    );

    const ui = fm.getUiStatus() as {
      instances: Array<{ name: string; context_pct: number | null }>;
    };
    const inst = ui.instances.find(i => i.name === "has-ctx");
    expect(inst?.context_pct).toBe(42);
  });

  it("includes display_name from fleet config", () => {
    const fm = new FleetManager(tmpDir);
    fm.fleetConfig = {
      defaults: {},
      instances: {
        "named-inst": {
          working_directory: "/tmp",
          display_name: "My Pretty Instance",
        },
      },
    } as any;
    mkdirSync(join(tmpDir, "instances/named-inst"), { recursive: true });

    const ui = fm.getUiStatus() as {
      instances: Array<{ name: string; display_name: string | undefined }>;
    };
    const inst = ui.instances.find(i => i.name === "named-inst");
    // Must include the exact configured display_name, not just any truthy value
    expect(inst?.display_name).toBe("My Pretty Instance");
  });

  it("includes display_name from classic channel when not in fleet config", () => {
    const fm = new FleetManager(tmpDir);
    fm.fleetConfig = {
      defaults: { backend: "claude-code" },
      instances: {},
    } as any;
    const classicChannels = new ClassicChannelManager(tmpDir, fm.logger);
    classicChannels.setPrimaryAdapterId("discord");
    // Register with displayName
    (classicChannels as any).channels.set("channel-1:discord", {
      instanceName: "classic-with-name",
      name: "classic-channel",
      channelId: "channel-1",
      adapterId: "discord",
      displayName: "Classic Display",
      createdAt: new Date().toISOString(),
    });
    fm.classicChannels = classicChannels;

    const ui = fm.getUiStatus() as {
      instances: Array<{ name: string; display_name: string | null }>;
    };
    const inst = ui.instances.find(i => i.name === "classic-with-name");
    expect(inst?.display_name).toBe("Classic Display");
  });

  // B1: Non-Claude ignores stale statusline.json model
  it("non-Claude backend ignores stale statusline.json model (B1 regression)", () => {
    const fm = new FleetManager(tmpDir);
    fm.fleetConfig = {
      defaults: { backend: "kiro-cli" },
      instances: {
        "kiro-with-stale": { working_directory: "/tmp", model: "claude-opus-4-5" },
      },
    } as any;
    mkdirSync(join(tmpDir, "instances/kiro-with-stale"), { recursive: true });
    // Simulate stale Claude statusline from a previous backend switch
    writeFileSync(
      join(tmpDir, "instances/kiro-with-stale/statusline.json"),
      JSON.stringify({ model: { display_name: "stale-claude-opus", name: "stale" } }),
    );

    const ui = fm.getUiStatus() as {
      instances: Array<{ name: string; model: string; model_source: string }>;
    };
    const inst = ui.instances.find(i => i.name === "kiro-with-stale");
    // Must use configured model, NOT stale statusline
    expect(inst?.model).toBe("claude-opus-4-5");
    expect(inst?.model_source).toBe("instance");
  });

  // B1: Claude live model uses readStatuslineModel semantics (display_name + id combo)
  it("Claude live model uses readStatuslineModel display format (B1 regression)", () => {
    const fm = new FleetManager(tmpDir);
    fm.fleetConfig = {
      defaults: { backend: "claude-code" },
      instances: {
        "claude-live": { working_directory: "/tmp", model: "configured-model" },
      },
    } as any;
    mkdirSync(join(tmpDir, "instances/claude-live"), { recursive: true });
    // readStatuslineModel reads model.id (not name) and combines with display_name
    // Fixture must use "id" field to match what readStatuslineModel actually reads
    writeFileSync(
      join(tmpDir, "instances/claude-live/statusline.json"),
      JSON.stringify({ model: { display_name: "Claude Opus 4.5", id: "claude-opus-4-5" } }),
    );

    const ui = fm.getUiStatus() as {
      instances: Array<{ name: string; model: string; model_source: string }>;
    };
    const inst = ui.instances.find(i => i.name === "claude-live");
    // readStatuslineModel returns "display_name (id)" when both differ
    expect(inst?.model).toBe("Claude Opus 4.5 (claude-opus-4-5)");
    expect(inst?.model_source).toBe("live");
  });

  // B1: Kiro CLI default shows resolved.display with "(default)" indicator
  it("Kiro CLI default model shows display format from resolver (B1 regression)", () => {
    const fm = new FleetManager(tmpDir);
    fm.fleetConfig = {
      defaults: { backend: "kiro-cli" }, // no model = Kiro default
      instances: {
        "kiro-default": { working_directory: "/tmp" },
      },
    } as any;
    mkdirSync(join(tmpDir, "instances/kiro-default"), { recursive: true });
    // Spy on resolveInstanceModel to return a deterministic cli-default scenario
    // This ensures the test verifies getUiStatus uses resolved.display, not resolved.model
    const spy = vi.spyOn(fm, "resolveInstanceModel").mockReturnValue({
      model: "auto",
      source: "cli-default",
      display: "auto (default)",
    });

    const ui = fm.getUiStatus() as {
      instances: Array<{ name: string; model: string; model_source: string }>;
    };
    const inst = ui.instances.find(i => i.name === "kiro-default");
    // Key: getUiStatus must use resolved.display (includes "(default)"), not resolved.model (bare "auto")
    expect(inst?.model).toBe("auto (default)");
    expect(inst?.model_source).toBe("cli-default");
    spy.mockRestore();
  });
});
