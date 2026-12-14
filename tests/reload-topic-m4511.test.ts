import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import yaml from "js-yaml";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { FleetManager } from "../src/fleet-manager.js";
import { removeFleetDir } from "./helpers/fleet-scratch-dir.js";

const guild = "123456789012345678";
const topic = "234567890123456789";
const channel = { type: "discord", mode: "topic", group_id: guild, bot_token_env: "M4511_TEST_BOT", access: { mode: "open" } };
const existing = { working_directory: "/tmp/existing" };
let fm: FleetManager, dir: string, path: string;
const createTopic = vi.fn(async (_name: string) => topic);
const sendText = vi.fn(async () => { throw new Error("10003 Unknown Channel (private detail)"); });
const ipc = vi.fn(() => true);

beforeEach(() => {
  vi.stubEnv(channel.bot_token_env, "synthetic");
  dir = mkdtempSync(join(tmpdir(), "m4511-"));
  path = join(dir, "fleet.yaml");
  writeFileSync(path, yaml.dump({ channels: [channel], instances: { existing } }));
  fm = new FleetManager(dir);
  fm.loadConfig(path);
  const adapter = { type: "discord", id: "discord", createTopic, sendText };
  fm.adapter = adapter as any;
  fm.worlds.set("discord", { adapter } as any);
  fm.instanceIpcClients.set("existing", { send: ipc } as any);
  vi.spyOn(fm, "startInstance").mockResolvedValue(undefined);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  await removeFleetDir(dir, fm);
});

it("binds only new unbound agents before start, persists and routes the new topic once", async () => {
  writeFileSync(path, yaml.dump({ channels: [channel], instances: {
    existing, added: { working_directory: "/tmp/project" },
    bound: { working_directory: "/tmp/bound", topic_id: "345678901234567890" },
  } }));
  const starts: unknown[] = [];
  vi.mocked(fm.startInstance).mockImplementation(async (name, config) => {
    if (name === "added") starts.push([config.topic_id, fm.routing.resolve(topic)?.name]);
  });
  expect((await (fm as any).reconcileInstances()).rejected).toBeUndefined();
  expect(starts).toEqual([[topic, "added"]]);
  expect((yaml.load(readFileSync(path, "utf8")) as any).instances.added.topic_id).toBe(topic);
  await (fm as any).reconcileInstances();
  expect(createTopic).toHaveBeenCalledExactlyOnceWith("project");
});

async function reply(extra = {}, envelope = {}) {
  await (fm as any).handleOutboundFromInstance("existing", {
    type: "fleet_outbound", tool: "reply", fleetRequestId: "tool_1_1",
    args: { chat_id: guild, text: "Here is the answer", ...extra }, ...envelope,
  });
  await vi.waitFor(() => expect(ipc).toHaveBeenCalledOnce());
}

it("keeps a failed topic reply with a warning, without claiming platform delivery", async () => {
  const delivered = vi.spyOn(fm as any, "afterReplyRouted");
  await reply();
  expect(ipc).toHaveBeenCalledWith(expect.objectContaining({ result: null, error: expect.stringContaining("10003") }));
  expect(delivered).not.toHaveBeenCalled();
  const rows = fm.webChatHistory.list("existing");
  expect(rows).toHaveLength(1);
  expect(rows[0].role).toBe("agent");
  expect(rows[0].text).toContain("Here is the answer");
  expect(rows[0].text).toContain("Discord");
  expect(rows[0].text).not.toContain("private detail");
  expect(rows[0].channel).toBeUndefined();
  expect(rows[0].anchor).toBeUndefined();
});

it("does not publish a rejected tool argument as a platform failure", async () => {
  await reply({ files: Array(21).fill("file") });
  expect(sendText).not.toHaveBeenCalled();
  expect(fm.webChatHistory.list("existing")).toEqual([]);
});

it("does not turn a failed daemon status into an answer", async () => {
  await reply({}, { statusOnly: true });
  expect(sendText).toHaveBeenCalledOnce();
  expect(fm.webChatHistory.list("existing")).toEqual([]);
});

it("does not create a topic on the old bot when the primary group changes", async () => {
  writeFileSync(path, yaml.dump({ channels: [{ ...channel, group_id: "456789012345678901" }],
    instances: { existing, added: { working_directory: "/tmp/project" } } }));
  expect((await (fm as any).reconcileInstances()).rejected).toBeUndefined();
  expect(createTopic).not.toHaveBeenCalled();
});

it("keeps the answer when topic creation and the subsequent platform send both fail", async () => {
  createTopic.mockRejectedValueOnce(new Error("missing permission"));
  writeFileSync(path, yaml.dump({ channels: [channel], instances: { existing, added: { working_directory: "/tmp/project" } } }));
  await (fm as any).reconcileInstances();
  expect(createTopic).toHaveBeenCalledOnce();
  expect(vi.mocked(fm.startInstance).mock.calls.some(([name, , topicMode]) => name === "added" && topicMode)).toBe(true);
  fm.instanceIpcClients.set("added", { send: ipc } as any);
  await (fm as any).handleOutboundFromInstance("added", {
    type: "fleet_outbound", tool: "reply", fleetRequestId: "tool_2_1",
    args: { chat_id: guild, text: "Recovered reply" },
  });
  await vi.waitFor(() => expect(ipc).toHaveBeenCalledOnce());
  expect(fm.webChatHistory.list("added")).toMatchObject([{ role: "agent", text: expect.stringMatching(/⚠️ .*Discord[\s\S]+Recovered reply/) }]);
});
