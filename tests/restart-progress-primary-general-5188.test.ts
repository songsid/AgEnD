/**
 * M-5188 (beta.6 host update): the primary channel's General (Discord) failed its first start and waited on its start
 * retry, so the only running General was another world's (Telegram). Restart/update progress — and its fresh completion
 * when the edit failed — went to that Telegram General. The progress belongs to the primary channel's General, from the
 * config, whether its agent is running yet or not: the message is the adapter's. Real FleetManager; no adapter connects.
 */
import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FleetManager } from "../src/fleet-manager.js";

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
