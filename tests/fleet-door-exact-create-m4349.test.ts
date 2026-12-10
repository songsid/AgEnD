/**
 * M-4349: handleCreate with the exact id the Fleet door's start_agent reserved. The id is used as it is (no topic
 * suffix), and a taken id is refused, never renamed (design §5.2 step 2). Same harness as #2910's web-only gates.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FleetManager } from "../src/fleet-manager.js";
import { CreateInstanceArgs } from "../src/outbound-schemas.js";
import { EXACT_AUTHORITY_ENDED, EXACT_NAME_TAKEN } from "../src/instance-lifecycle.js";

const dirs: string[] = [];
const temp = (prefix: string) => { const d = mkdtempSync(join(tmpdir(), prefix)); dirs.push(d); return d; };
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

function fleet(extra = "") {
  const dataDir = temp("agend-4349-exact-");
  vi.stubEnv("AGEND_HOME", dataDir);
  const configPath = join(dataDir, "fleet.yaml");
  writeFileSync(configPath, `instances: {}\n${extra}`);
  const fm = new FleetManager(dataDir);
  fm.loadConfig(configPath);
  const topic = vi.spyOn(fm, "createForumTopic").mockResolvedValue("901");
  const deleteTopic = vi.fn().mockResolvedValue(undefined);
  vi.spyOn(fm as any, "getForumTopicDeleter").mockReturnValue(deleteTopic);
  vi.spyOn(fm.lifecycle, "start").mockResolvedValue(undefined);
  vi.spyOn(fm, "connectIpcToInstance").mockResolvedValue(undefined);
  const create = async (args: Record<string, unknown>, exact?: { name: string; current?: () => boolean }) => {
    let result: any; let error: string | undefined;
    const option = exact ? { name: exact.name, marker: `tok:${exact.name}`, current: exact.current ?? (() => true) } : undefined;
    await fm.lifecycle.handleCreate(CreateInstanceArgs.parse(args), (r, e) => { result = r; error = e; }, undefined, undefined, undefined, undefined, undefined, option);
    return { result, error };
  };
  return { fm, dataDir, topic, deleteTopic, create };
}
const CHANNEL = "channel:\n  type: telegram\n  mode: topic\n  bot_token_env: T\n  group_id: -100\n  access: { mode: locked, allowed_users: [1] }\n";

describe("handleCreate with an exact id (M-4349)", () => {
  it("uses the id as it is, in its default workspace, with no topic suffix", async () => {
    const h = fleet(CHANNEL);
    const { result, error } = await h.create({ topic_name: "Release notes", tool_set: "worker" }, { name: "release-notes" });
    expect([error, result.name, result.topic_id]).toEqual([undefined, "release-notes", "901"]);
    expect(h.fm.fleetConfig!.instances["release-notes"]!.working_directory).toBe(join(h.dataDir, "workspaces", "release-notes"));
    expect(h.fm.fleetConfig!.instances["release-notes"]!.tool_set).toBe("worker");
    expect(h.fm.fleetConfig!.instances["release-notes"]!.door_operation).toBe("tok:release-notes");   // the ownership marker, with the config
  });
  it("a door call revoked while its topic is being made creates nothing: refused before the config write, topic removed (#5089 review)", async () => {
    const h = fleet(CHANNEL);
    let allowed = true;
    h.topic.mockImplementation(async () => { allowed = false; return "903"; });
    const { error } = await h.create({ topic_name: "Revoked" }, { name: "revoked", current: () => allowed });
    expect(error).toMatch(new RegExp(EXACT_AUTHORITY_ENDED));
    expect("revoked" in h.fm.fleetConfig!.instances).toBe(false);
    expect(h.deleteTopic).toHaveBeenCalled();
  });
  it("a door call with no authority at the start makes no topic", async () => {
    const h = fleet(CHANNEL);
    expect((await h.create({ topic_name: "X" }, { name: "x", current: () => false })).error).toBe(EXACT_AUTHORITY_ENDED);
    expect(h.topic).not.toHaveBeenCalled();
  });
  it("an ordinary create never writes door_operation, whatever its arguments say", async () => {
    const h = fleet();
    await h.create({ topic_name: "plain", door_operation: "tok:forged" });
    expect(h.fm.fleetConfig!.instances["plain"]!.door_operation).toBeUndefined();
  });
  it("refuses a taken id before making a topic: an existing agent, a leftover folder, General's name", async () => {
    const h = fleet(CHANNEL);
    await h.create({ topic_name: "A" }, { name: "a" });
    mkdirSync(h.fm.getInstanceDir("b"), { recursive: true });
    h.topic.mockClear();
    for (const name of ["a", "b", "general"]) expect((await h.create({ topic_name: "X" }, { name })).error).toBe(EXACT_NAME_TAKEN);
    expect(h.topic).not.toHaveBeenCalled();
    expect(Object.keys(h.fm.fleetConfig!.instances)).toEqual(["a"]);
  });
  it("refuses an id that is not already in its clean form", async () => {
    const h = fleet();
    expect((await h.create({ topic_name: "X" }, { name: "Release Notes" })).error).toBe(EXACT_NAME_TAKEN);
  });
  it("taken while its topic was being made: refused and the topic is removed, never renamed", async () => {
    const h = fleet(CHANNEL);
    h.topic.mockImplementation(async () => { h.fm.fleetConfig!.instances["late"] = { working_directory: "/elsewhere" } as never; return "902"; });
    const { error } = await h.create({ topic_name: "Late" }, { name: "late" });
    expect(error).toMatch(new RegExp(EXACT_NAME_TAKEN));
    expect(h.deleteTopic).toHaveBeenCalled();
    expect(h.fm.fleetConfig!.instances["late"]!.working_directory).toBe("/elsewhere");
    expect(Object.keys(h.fm.fleetConfig!.instances).filter(n => n.startsWith("late"))).toEqual(["late"]);
  });
  it("without the option, naming is unchanged", async () => {
    const h = fleet(CHANNEL);
    expect((await h.create({ topic_name: "helper" })).result.name).toBe("helper-t901");
  });
});
