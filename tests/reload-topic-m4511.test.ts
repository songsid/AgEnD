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
const sendText = vi.fn<() => Promise<{ chatId: string; messageId: string }>>(async () => { throw new Error("10003 Unknown Channel (private detail)"); });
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

it.each(["manual binding", "replacement", "connection", "live binding", "live replacement"])(
  "discards the pending topic batch after a concurrent %s", async change => {
    const added = { working_directory: "/tmp/project" };
    const manual = "987654321012345678";
    const config = { channels: [channel], instances: { existing, first: { working_directory: "/tmp/first" }, added } };
    writeFileSync(path, yaml.dump(config));
    let release!: (id: string) => void;
    createTopic.mockResolvedValueOnce("123456789012345670").mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
    const pending = (fm as any).reconcileInstances();
    await vi.waitFor(() => expect(createTopic).toHaveBeenCalledTimes(2));
    expect(fm.fleetConfig!.instances.first.topic_id).toBeUndefined();
    if (change === "live binding") fm.fleetConfig!.instances.added.topic_id = manual;
    else if (change === "live replacement") fm.fleetConfig!.instances.added = { ...fm.fleetConfig!.instances.added };
    else if (change === "connection") config.channels = [{ ...channel, group_id: manual }];
    else Object.assign(added, change === "manual binding" ? { topic_id: manual } : { working_directory: "/tmp/replaced" });
    const edited = yaml.dump(config);
    writeFileSync(path, edited);
    release(topic);
    await pending;
    expect(readFileSync(path, "utf8")).toBe(edited);
    expect(fm.fleetConfig!.instances.added.topic_id).toBe(change === "live binding" ? manual : undefined);
    expect(fm.routing.resolve(topic)).toBeUndefined();
    expect(fm.startInstance).not.toHaveBeenCalled();
    if (change === "manual binding" || change === "replacement") {
      const replacement = "876543210123456789";
      if (change === "replacement") createTopic.mockResolvedValueOnce(replacement);
      expect((fm as any).reloadPending).toBe(true);
      const starts = new Map<string, unknown>();
      vi.mocked(fm.startInstance).mockImplementation(async (name, config) => {
        starts.set(name, [config.topic_id, fm.routing.resolve(String(config.topic_id))?.name]);
      });
      await (fm as any).reconcileInstances();
      expect(starts.get("first")).toEqual(["123456789012345670", "first"]);
      expect(starts.get("added")).toEqual([change === "replacement" ? replacement : manual, "added"]);
      expect(createTopic).toHaveBeenCalledTimes(change === "replacement" ? 3 : 2);
      expect(fm.routing.resolve(topic)).toBeUndefined();
      expect((yaml.load(readFileSync(path, "utf8")) as any).instances.first.topic_id).toBe("123456789012345670");
    }
  },
);

it.each([0, 1])("distinguishes file failure after text and %i delivered files", async delivered => {
  sendText.mockResolvedValueOnce({ chatId: guild, messageId: "posted" });
  const sendFile = vi.fn<() => Promise<{ chatId: string; messageId: string }>>(async () => { throw new Error("attachment failed"); });
  if (delivered) sendFile.mockResolvedValueOnce({ chatId: guild, messageId: "file" });
  fm.adapter!.sendFile = sendFile;
  await reply({ files: ["first.txt", "second.txt"] });
  expect(sendFile).toHaveBeenCalledTimes(delivered + 1);
  const failed = delivered ? '"second.txt".' : '"first.txt". Not attempted: "second.txt".';
  expect(ipc).toHaveBeenCalledWith(expect.objectContaining({
    result: null,
    error: `Reply text delivered. File delivery failed for ${failed} Retry only missing files, do not resend the text. Details: attachment failed`,
  }));
  await vi.waitFor(() => expect(fm.webChatHistory.list("existing")).toHaveLength(1));
  const [row] = fm.webChatHistory.list("existing");
  expect(row.text).toContain("The reply text reached Discord");
  expect(row.text).toContain("Here is the answer");
  expect(row.text).not.toContain("Could not deliver this reply");
  expect(row.channel).toBeUndefined();
});

it.each(["unbound", "bound", "rebound"])("rechecks the entire batch with a third %s agent", async state => {
  const ids = { first: "110000000000000001", edited: "110000000000000002", third: "110000000000000003" };
  const manual = "110000000000000004";
  const before = "110000000000000005";
  const config = { channels: [channel], instances: {
    existing,
    first: { working_directory: "/tmp/first" },
    edited: { working_directory: "/tmp/edited", topic_id: undefined as string | undefined },
    third: { working_directory: "/tmp/third", topic_id: state === "unbound" ? undefined : before },
  } };
  writeFileSync(path, yaml.dump(config));
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  createTopic.mockResolvedValueOnce(ids.first).mockImplementationOnce(async () => {
    await held;
    return ids.edited;
  });
  if (state === "unbound") createTopic.mockResolvedValueOnce(ids.third);
  const starts: unknown[] = [];
  vi.mocked(fm.startInstance).mockImplementation(async (name, cfg) => {
    if (name !== "existing") starts.push([name, cfg.topic_id, fm.routing.resolve(String(cfg.topic_id))?.name]);
  });
  const pending = (fm as any).reconcileInstances();
  await vi.waitFor(() => expect(createTopic).toHaveBeenCalledWith("edited"));
  // The rebound control changes only the third (already-bound) agent during the await.
  if (state === "rebound") config.instances.third.topic_id = ids.third;
  else config.instances.edited.topic_id = manual;
  writeFileSync(path, yaml.dump(config));
  release();
  await pending;
  expect(starts).toEqual([]);
  await (fm as any).reconcileInstances();
  const expected = { first: ids.first, edited: state === "rebound" ? ids.edited : manual, third: state === "bound" ? before : ids.third };
  expect(starts).toEqual(Object.entries(expected).map(([name, id]) => [name, id, name]));
  const saved = (yaml.load(readFileSync(path, "utf8")) as any).instances;
  for (const [name, id] of Object.entries(expected)) expect(saved[name].topic_id).toBe(id);
  await (fm as any).reconcileInstances();
  expect(createTopic.mock.calls.flat()).toEqual(state === "unbound" ? ["first", "edited", "third"] : ["first", "edited"]);
});
