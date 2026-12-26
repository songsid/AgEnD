/**
 * M-5188 (beta.6 host update): the primary channel's General (Discord) failed its first start and waited on its start
 * retry, so the only running General was another world's (Telegram). Restart/update progress — and its fresh completion
 * when the edit failed — went to that Telegram General. The progress belongs to the primary channel's General, from the
 * config, whether its agent is running yet or not: the message is the adapter's. Real FleetManager; no adapter connects.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadFleetConfigSource } from "../src/config.js";
import { FleetManager } from "../src/fleet-manager.js";
import { TmuxManager } from "../src/tmux-manager.js";

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

function fleet(order: Array<"discord" | "telegram"> = ["discord", "telegram"]) {
  const dir = mkdtempSync(join(tmpdir(), "agend-5188-")); dirs.push(dir);
  const fm = new FleetManager(dir) as any;
  const channel = { discord: { id: "discord", type: "discord", group_id: "guild-1" }, telegram: { id: "telegram", type: "telegram", group_id: "-100200" } };
  fm.fleetConfig = {
    channels: order.map(o => channel[o]),
    instances: {
      general: { working_directory: dir, general_topic: true, channel_id: "discord", topic_id: "topic-general" },
      "general-telegram": { working_directory: dir, general_topic: true, channel_id: "telegram", topic_id: 1 },
      worker: { working_directory: dir, channel_id: "discord", topic_id: "topic-worker" },
    },
  };
  const adapters = { discord: { id: "discord", type: "discord" }, telegram: { id: "telegram", type: "telegram" } };
  fm.worlds.set("discord", { adapter: adapters.discord, groupId: "guild-1" });
  fm.worlds.set("telegram", { adapter: adapters.telegram, groupId: "-100200" });
  return { fm, adapters };
}
const running = (fm: any, ...names: string[]) => { fm.daemons.clear(); for (const n of names) fm.daemons.set(n, {}); };

describe("M-5188: restart and update progress go to the primary channel's General", () => {
  it("the primary General still starting (only the Telegram one running): progress goes to the Discord General anyway", () => {
    const { fm, adapters } = fleet();
    running(fm, "general-telegram", "worker");
    expect(fm.findGeneralInstance()).toBe("general-telegram");          // what it used before
    const target = fm.restartProgressTarget();
    expect(target).toMatchObject({ adapter: adapters.discord, chatId: "guild-1", threadId: "topic-general" });
  });
  it("both running, or none yet: the primary General", () => {
    const { fm, adapters } = fleet();
    for (const names of [["general", "general-telegram"], ["general-telegram", "general"], []]) {
      running(fm, ...names);
      expect(fm.restartProgressTarget(), names.join(",")).toMatchObject({ adapter: adapters.discord, chatId: "guild-1" });
    }
  });
  it("Telegram first in channels: its General is the primary one", () => {
    const { fm, adapters } = fleet(["telegram", "discord"]);
    running(fm, "general");
    expect(fm.restartProgressTarget()).toMatchObject({ adapter: adapters.telegram, chatId: "-100200", threadId: "1" });
  });
  it("no General on the primary channel: the running General, as before", () => {
    const { fm, adapters } = fleet();
    fm.fleetConfig.instances.general.general_topic = false;
    running(fm, "general-telegram");
    expect(fm.restartProgressTarget()).toMatchObject({ adapter: adapters.telegram, chatId: "-100200" });
  });
});

/** M-5200 (Prism on #5779): what is sent to the primary channel's group carries that channel's thread, never another General's. */
describe("M-5200: a message to the primary channel's group uses its own General's thread", () => {
  function sending(order?: Array<"discord" | "telegram">) {
    const f = fleet(order), sent: Array<{ on: string; chat: string; thread?: string }> = [];
    f.fm.fleetConfig.channel = f.fm.fleetConfig.channels[0];                       // as config.ts loads it
    for (const [on, adapter] of Object.entries(f.adapters) as Array<[string, any]>) {
      adapter.sendText = async (chat: string, _text: string, opts?: { threadId?: string }) => { sent.push({ on, chat, thread: opts?.threadId }); return { messageId: "m", chatId: chat, threadId: opts?.threadId }; };
      f.fm.adapters.set(on, adapter);
    }
    f.fm.adapter = f.adapters[order?.[0] ?? "discord"];
    vi.spyOn(f.fm, "readyProgressAdapter").mockImplementation((id: any) => (f.adapters as any)[id]);
    f.fm.configuredStartupInstanceNames = () => ["general", "general-telegram", "worker"];
    return { ...f, sent };
  }
  const PATHS: Array<[string, (fm: any) => Promise<unknown>]> = [
    ["the ready line after an update commits", fm => fm.announceUpdateCommitted(fm.fleetConfig, true)],
    ["the notice for a restart from Settings", fm => fm.postSelfRestartNotice()],
    // Stopped right after its first message, before any agent (or tmux) is touched.
    ["the graceful restart's notice", async fm => {
      fm.configPath = "/unused"; fm.probeCliEnvs = () => {}; fm.recordWorkingRestartIntent = () => {};
      for (const name of fm.daemons.keys()) fm.daemons.set(name, { getInstanceState: () => "idle", waitForIdle: async () => {} });
      fm.restartProgressTarget = () => { throw new Error("stop here"); };
      await expect(fm.restartInstances()).rejects.toThrow("stop here");
    }],
  ];
  it.each(PATHS)("%s: only the Telegram General running, it still goes to the Discord General's thread", async (_what, send) => {
    const { fm, sent } = sending(); running(fm, "general-telegram", "worker");
    await send(fm);
    expect(sent).toEqual([{ on: "discord", chat: "guild-1", thread: "topic-general" }]);
  });
  it.each(PATHS)("%s: no General on the primary channel, no thread is borrowed", async (_what, send) => {
    const { fm, sent } = sending(); fm.fleetConfig.instances.general.general_topic = false; running(fm, "general-telegram");
    await send(fm);
    expect(sent).toEqual([{ on: "discord", chat: "guild-1", thread: undefined }]);
  });
  it.each(PATHS)("%s: Telegram first, its own General's thread", async (_what, send) => {
    const { fm, sent } = sending(["telegram", "discord"]); running(fm, "general");
    await send(fm);
    expect(sent).toEqual([{ on: "telegram", chat: "-100200", thread: "1" }]);
  });

  // Both keys set: `channel`, here Telegram's, is ignored (the validator warns).
  const MIXED = `
channel: { id: telegram, type: telegram, mode: topic, bot_token_env: T, group_id: "-100200" }
channels:
  - { id: discord, type: discord, mode: topic, bot_token_env: D, group_id: "guild-1" }
  - { id: telegram, type: telegram, mode: topic, bot_token_env: T, group_id: "-100200" }
instances:
  general: { working_directory: /w/general, general_topic: true, channel_id: discord, topic_id: topic-general }
  general-telegram: { working_directory: /w/tg, general_topic: true, channel_id: telegram, topic_id: 1 }
  worker: { working_directory: /w/worker, channel_id: discord, topic_id: topic-worker }
  worker-telegram: { working_directory: /w/wtg, channel_id: telegram, topic_id: 77 }
`;
  function mixed() {
    const f = sending(); f.fm.fleetConfig = loadFleetConfigSource(MIXED);
    expect(f.fm.fleetConfig.channel.id).toBe("discord");           // M-5266: the loader follows `channels`…
    f.fm.fleetConfig.channel = f.fm.fleetConfig.channels[1];       // …and these paths don't depend on it
    f.fm.hubContactRestricted = () => false;                       // no delivery store here (its timer would never end)
    running(f.fm, "general-telegram", "worker");
    return f;
  }
  it.each(PATHS)("%s: a leftover `channel` for Telegram beside `channels`: group and thread are both Discord's", async (_what, send) => {
    const { fm, sent } = mixed(); await send(fm);
    expect(sent).toEqual([{ on: "discord", chat: "guild-1", thread: "topic-general" }]);
  });
  it("after a graceful restart, each agent's topic is told on its own connection and group", async () => {
    vi.useFakeTimers();
    try {
      const { fm, sent } = mixed(), done = fm.notifyInstancesRestarted("guild-1"); await vi.runAllTimersAsync(); await done;
      expect(sent).toEqual([{ on: "discord", chat: "guild-1", thread: "topic-general" }, { on: "telegram", chat: "-100200", thread: "1" },
        { on: "discord", chat: "guild-1", thread: "topic-worker" }, { on: "telegram", chat: "-100200", thread: "77" }]);
    } finally { vi.useRealTimers(); }
  });
  /** The whole graceful restart, with agents, tmux and the CLI probes inert. */
  async function restart(fm: any) {
    vi.useFakeTimers(); const windows = vi.spyOn(TmuxManager, "listWindows").mockResolvedValue([]);
    try {
      Object.assign(fm, { configPath: "/unused", loadConfig: () => loadFleetConfigSource(MIXED), probeCliEnvs() {}, recordWorkingRestartIntent() {}, clearStatuslineWatchers() {},
        startStatuslineWatcher() {}, reregisterClassicChannels() {}, stopInstancesInBatches: async () => {}, startInstanceUnattended: async () => true, startInstancesWithConcurrency: async () => {} });
      for (const name of [...fm.daemons.keys()]) fm.daemons.set(name, { getInstanceState: () => "idle", waitForIdle: async () => {} });
      const done = fm.restartInstances(); await vi.runAllTimersAsync(); await done;
    } finally { windows.mockRestore(); vi.useRealTimers(); }
  }
  const telegramTopics = [{ on: "telegram", chat: "-100200", thread: "1" }, { on: "telegram", chat: "-100200", thread: "77" }];
  it("a graceful restart with the primary channel down: Telegram's agents are still told, and every agent gets its reminder", async () => {
    const { fm, sent, adapters } = mixed();
    fm.adapter = null; fm.adapters.delete("discord"); fm.worlds.delete("discord");
    vi.mocked(fm.readyProgressAdapter).mockImplementation((id: any) => id === "telegram" ? adapters.telegram : undefined);
    const reminded: unknown[] = [];
    for (const name of ["worker", "worker-telegram"]) fm.instanceIpcClients.set(name, { connected: true, close: async () => {}, send: (m: any) => reminded.push([name, m.meta.chat_id, m.meta.thread_id]) });
    const clear = fm.instanceIpcClients.clear; fm.instanceIpcClients.clear = () => {};       // the restarted agents' own links
    try { await restart(fm); } finally { fm.instanceIpcClients.clear = clear; }
    expect(sent).toEqual(telegramTopics);
    expect(reminded).toEqual([["worker", "guild-1", "topic-worker"], ["worker-telegram", "-100200", "77"]]);
  });
  it("a graceful restart with Telegram registered but not ready: nothing is sent on it, or to Discord in its place", async () => {
    const { fm, sent, adapters } = mixed();
    vi.mocked(fm.readyProgressAdapter).mockRestore();                                       // the real readiness check
    (adapters.discord as any).getHealthSnapshot = () => ({ isReady: true }); (adapters.telegram as any).getHealthSnapshot = () => ({ isReady: false });
    expect(fm.worlds.has("telegram")).toBe(true);
    await restart(fm);
    expect(sent.filter(m => m.on === "telegram")).toEqual([]);
    expect(sent.every(m => m.chat === "guild-1" && /^topic-/.test(m.thread ?? ""))).toBe(true);
    expect(sent.map(m => m.thread)).toContain("topic-worker");
  });
});
