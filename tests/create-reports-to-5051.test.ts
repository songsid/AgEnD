// #5051: an agent that creates instances over MCP becomes their reports_to by default; the call can name another
// parent or null. The validator's rules (an existing instance, General a root) still hold.
import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import yaml from "js-yaml";
import { FleetManager } from "../src/fleet-manager.js";
import { WINDOWS_REPORTS_TO_REFUSED, outboundHandlers } from "../src/outbound-handlers.js";
import { NativeInstanceCreateArgs } from "../src/native-instance-input.js";

const dirs: string[] = [];
const temp = (prefix: string) => { const dir = mkdtempSync(join(tmpdir(), prefix)); dirs.push(dir); return dir; };
afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function fleet(instances: Record<string, unknown>, extra: Record<string, unknown> = {}) {
  const dataDir = temp("agend-create-reports-"), path = join(dataDir, "fleet.yaml");
  writeFileSync(path, yaml.dump({
    channel: { type: "telegram", mode: "topic", bot_token_env: "T", group_id: -100, access: { mode: "locked", allowed_users: [1] } },
    defaults: {}, instances, ...extra,
  }));
  const fm = new FleetManager(dataDir);
  fm.loadConfig(path);
  let topic = 900;
  const createTopic = vi.spyOn(fm, "createForumTopic").mockImplementation(async () => String(++topic));
  vi.spyOn(fm.lifecycle, "start").mockResolvedValue(undefined);
  vi.spyOn(fm, "connectIpcToInstance").mockResolvedValue(undefined);
  const saved = () => (yaml.load(readFileSync(path, "utf8")) as any).instances;
  return { fm, saved, createTopic };
}

async function call(fm: FleetManager, tool: string, args: Record<string, unknown>, instanceName?: string) {
  let result: any, error: string | undefined;
  await outboundHandlers.get(tool)!(fm as never, args, (value, message) => { result = value; error = message; }, { instanceName } as never);
  return { result, error };
}

describe("create_instance reports_to (#5051)", () => {
  it("files a leader's new agent under the leader", async () => {
    const lead = temp("agend-lead-"), { fm, saved } = fleet({ lead: { working_directory: lead } });
    const out = await call(fm, "create_instance", { topic_name: "helper" }, "lead");
    expect(out.error).toBeUndefined();
    expect(saved()[out.result.name]).toMatchObject({ reports_to: "lead" });
    expect(fm.orgChart().instances[out.result.name].reports_to).toBe("lead");
  });

  it("leaves General's new agents top-level, unless General names a parent", async () => {
    const { fm, saved } = fleet({ general: { working_directory: temp("agend-general-"), general_topic: true }, lead: { working_directory: temp("agend-lead-") } });
    const out = await call(fm, "create_instance", { topic_name: "helper" }, "general");
    expect(out.error).toBeUndefined();
    expect(saved()[out.result.name]).not.toHaveProperty("reports_to");
    const named = await call(fm, "create_instance", { topic_name: "under-lead", reports_to: "lead" }, "general");
    expect(saved()[named.result.name].reports_to).toBe("lead");
    expect(saved().general).not.toHaveProperty("reports_to");
  });

  it("uses a named parent, or none for null", async () => {
    const { fm, saved } = fleet({ lead: { working_directory: temp("agend-lead-") }, other: { working_directory: temp("agend-other-") } });
    const named = await call(fm, "create_instance", { topic_name: "named", reports_to: "other" }, "lead");
    const none = await call(fm, "create_instance", { topic_name: "none", reports_to: null }, "lead");
    expect(saved()[named.result.name].reports_to).toBe("other");
    expect(saved()[none.result.name]).not.toHaveProperty("reports_to");
  });

  it("refuses an unknown parent before making a topic", async () => {
    const { fm, saved, createTopic } = fleet({ lead: { working_directory: temp("agend-lead-") } });
    const out = await call(fm, "create_instance", { topic_name: "lost", reports_to: "nobody" }, "lead");
    expect(out.error).toBe('reports_to: unknown instance "nobody"');
    expect(createTopic).not.toHaveBeenCalled();
    expect(Object.keys(saved())).toEqual(["lead"]);
  });

  it("gives a create from outside the fleet no default parent", async () => {
    const { fm, saved } = fleet({ lead: { working_directory: temp("agend-lead-") } });
    const web = await fm.lifecycle.handleCreate({ topic_name: "web" }, () => {}).then(() => saved());
    expect(Object.values(web).filter((i: any) => i.reports_to)).toEqual([]);
    const outside = await call(fm, "create_instance", { topic_name: "outside" }, "not-in-fleet");
    expect(outside.error).toBeUndefined();
    expect(saved()[outside.result.name]).not.toHaveProperty("reports_to");
  });
});

describe("create_instance reports_to on a Windows request (#5051 review)", () => {
  it("never adds a default, passes null through as nothing, and refuses a named parent", async () => {
    const { fm } = fleet({ lead: { working_directory: temp("agend-lead-") } });
    const requestWindowsCreate = vi.fn(async (_caller: string, _args: Record<string, unknown>) => ({ id: "native-create", state: "pending" }));
    Object.assign(fm, { requestWindowsCreate });
    const named = await call(fm, "create_instance", { runtime: "windows", topic_name: "win", reports_to: "lead" }, "lead");
    expect(named.error).toBe(WINDOWS_REPORTS_TO_REFUSED);
    expect(requestWindowsCreate).not.toHaveBeenCalled();
    for (const extra of [{}, { reports_to: null }]) {
      requestWindowsCreate.mockClear();
      const out = await call(fm, "create_instance", { runtime: "windows", topic_name: "win", ...extra }, "lead");
      expect(out.error).toBeUndefined();
      const args = requestWindowsCreate.mock.calls[0]![1];
      expect(args).not.toHaveProperty("reports_to");
      expect(NativeInstanceCreateArgs.safeParse(args).success).toBe(true);
    }
  });
});

describe("deploy_template reports_to (#5051)", () => {
  const template = { templates: { pack: { instances: { dev: {} } } } };   // one role: roles share a directory unless given a branch

  it("leaves General's deployed agents top-level", async () => {
    const { fm, saved } = fleet({ general: { working_directory: temp("agend-general-"), general_topic: true } }, template);
    const out = await call(fm, "deploy_template", { template: "pack", directory: temp("agend-deploy-general-"), name: "gen" }, "general");
    expect(out.error).toBeUndefined();
    expect(out.result.instances).toHaveLength(1);
    for (const { name } of out.result.instances) expect(saved()[name]).not.toHaveProperty("reports_to");
  });

  it("files every deployed agent under the caller", async () => {
    const repo = temp("agend-deploy-repo-"), { fm, saved } = fleet({ lead: { working_directory: temp("agend-lead-") } }, template);
    const out = await call(fm, "deploy_template", { template: "pack", directory: repo, name: "one" }, "lead");
    expect(out.error).toBeUndefined();
    expect(out.result.instances).toHaveLength(1);
    for (const { name } of out.result.instances) expect(saved()[name].reports_to).toBe("lead");
  });

  it("uses a named parent or none, and refuses an unknown one before creating anything", async () => {
    const { fm, saved, createTopic } = fleet({ lead: { working_directory: temp("agend-lead-") }, other: { working_directory: temp("agend-other-") } }, template);
    const lost = await call(fm, "deploy_template", { template: "pack", directory: temp("agend-deploy-lost-"), name: "lost", reports_to: "nobody" }, "lead");
    expect(lost.error).toBe('reports_to: unknown instance "nobody"');
    expect(createTopic).not.toHaveBeenCalled();
    const named = await call(fm, "deploy_template", { template: "pack", directory: temp("agend-deploy-named-"), name: "named", reports_to: "other" }, "lead");
    expect(named.result.instances).toHaveLength(1);
    for (const { name } of named.result.instances) expect(saved()[name].reports_to).toBe("other");
    const none = await call(fm, "deploy_template", { template: "pack", directory: temp("agend-deploy-none-"), name: "none", reports_to: null }, "lead");
    expect(none.result.instances).toHaveLength(1);
    for (const { name } of none.result.instances) expect(saved()[name]).not.toHaveProperty("reports_to");
  });
});
