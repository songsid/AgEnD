/**
 * M-5266 (same family as #5779): the primary connection is channels[0]. Two things left code that read `channel` alone with the
 * wrong one or none: a `channel` left beside `channels` (the validator says it is ignored), and removing a connection in Settings, which
 * drops `channel` from memory until the config is next loaded. No adapter connects and nothing real is sent.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadFleetConfigSource, primaryChannel } from "../src/config.js";
import { FleetManager } from "../src/fleet-manager.js";
import { outboundHandlers } from "../src/outbound-handlers.js";
import { TopicCommands } from "../src/topic-commands.js";
import { isWebOnlyFleetConfig } from "../src/web-only-fleet.js";

const OLD = `channel: { id: telegram, type: telegram, mode: topic, bot_token_env: M5266_TG, group_id: "-100200", mirror_topic_id: 9 }\n`;
const LIST = `channels:
  - { id: discord, type: discord, mode: topic, bot_token_env: M5266_DC, group_id: guild-1, mirror_topic_id: mirror-dc }
  - { id: telegram, type: telegram, mode: topic, bot_token_env: M5266_TG, group_id: "-100200" }
`;
const REST = `defaults: {}
instances:
  alice: { working_directory: /w/a, channel_id: discord, topic_id: "11" }
  bob: { working_directory: /w/b, channel_id: discord, topic_id: "22" }
`;
/** The two states a reader of \`channel\` gets wrong. */
const STATES: Array<[string, () => any]> = [
  ["a `channel` for Telegram left beside `channels`", () => loadFleetConfigSource(OLD + LIST + REST)],
  ["a connection was just removed in Settings (no `channel` in memory)", () => { const c = loadFleetConfigSource(LIST + REST) as any; delete c.channel; return c; }],
];
const dirs: string[] = [];
const scratch = () => { const d = mkdtempSync(join(tmpdir(), "agend-5266-")); dirs.push(d); return d; };
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

describe("M-5266: the loader", () => {
  it("`channels` decides: `channel` is its first entry, whatever the old key says", () => {
    for (const source of [LIST + REST, OLD + LIST + REST]) {
      const c = loadFleetConfigSource(source) as any;
      expect(c.channel).toBe(c.channels[0]); expect(primaryChannel(c)?.id).toBe("discord");
    }
  });
  it("only the old key: unchanged. An empty `channels` beside it is no connection at all", () => {
    const old = loadFleetConfigSource(OLD + REST) as any;
    expect(old.channel).toMatchObject({ id: "telegram", group_id: "-100200" }); expect(old.channels).toEqual([old.channel]); expect(primaryChannel(old)).toBe(old.channel);
    const none = loadFleetConfigSource(`${OLD}channels: []\n${REST}`);
    expect(none.channel).toBeUndefined(); expect(primaryChannel(none)).toBeUndefined(); expect(isWebOnlyFleetConfig(none)).toBe(true);
  });
  it("an unrelated save leaves the old key in the file exactly as it was", () => {
    const dir = scratch(), file = join(dir, "fleet.yaml"); writeFileSync(file, OLD + LIST + REST);
    const fm = new FleetManager(dir) as any; fm.configPath = file; fm.fleetConfig = fm.loadConfig(file);
    fm.fleetConfig.instances.bob.description = "tester"; fm.saveFleetConfig();
    const after = readFileSync(file, "utf8");
    expect(after).toContain("tester"); expect(after).toContain(OLD); expect(after).toContain(LIST);
  });
});

describe.each(STATES)("M-5266: %s", (_name, config) => {
  it("the mirror topic: the primary connection's topic, in its group", () => {
    vi.useFakeTimers();
    const fm = new FleetManager(scratch()) as any, sent: unknown[] = [];
    fm.fleetConfig = config();
    fm.adapter = { id: "discord", sendText: async (chat: string, _text: string, o: { threadId?: string }) => { sent.push([chat, o.threadId]); } };
    fm.queueMirrorMessage("alice → bob: hi"); vi.advanceTimersByTime(3_000);
    expect(sent).toEqual([["guild-1", "mirror-dc"]]);
  });
  it("a message between agents is still posted in both topics, in the primary group", async () => {
    const sent: unknown[] = []; let error: unknown;
    const ctx = { fleetConfig: config(), instanceIpcClients: new Map([["bob", { connected: true }]]), sessionRegistry: new Map(), lifecycle: { daemons: new Map() }, getInstanceStatus: () => "running",
      adapter: { sendText: async (chat: string, _text: string, o?: { threadId?: string }) => { sent.push([chat, o?.threadId]); return { messageId: "m", chatId: chat }; } },
      logger: { info() {}, warn() {}, error() {}, debug() {} }, admitDurableDelivery: () => ({ deliveryId: "d1", state: "queued", duplicate: false }), queueMirrorMessage() {} };
    await outboundHandlers.get("send_to_instance")!(ctx as never, { instance_name: "bob", message: "hi" } as never, (_r, err) => { error = err; }, { instanceName: "alice" } as never);
    expect(error).toBeUndefined();
    expect(sent).toEqual([["guild-1", "22"], ["guild-1", "11"]]);
  });
  it("a new agent gets its topic, by the primary bot's token", async () => {
    vi.stubEnv("M5266_DC", "set"); vi.stubEnv("M5266_TG", "");
    const fleetConfig = config(); fleetConfig.instances.carol = { working_directory: "/w/carol", channel_id: "discord" };
    const createForumTopic = vi.fn(async () => "topic-carol");
    const topics = new TopicCommands({ fleetConfig, createForumTopic, logger: { info() {}, warn() {}, error() {}, debug() {} } } as never);
    expect([...await topics.createMissingTopics()]).toEqual([["carol", "topic-carol"]]);
  });
});
