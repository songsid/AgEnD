/**
 * M-4372: an agent may delete the agents it created. Which agent created which is the Fleet's own record
 * (instance-provenance.ts), out of fleet.yaml, so Settings and an agent's config tools can't reach it. A creator is
 * bound by its nonce: a later agent under a removed creator's name gets none of the old one's authority.
 * deployed_by (teardown's authority) stays in fleet.yaml, and Settings keeps its stored value whatever a request sends.
 * Real FleetManager; agent starts are stubbed (no CLI, no tmux).
 */
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import yaml from "js-yaml";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeProbeWorker } from "./helpers/probe-worker.js";
import { FleetManager } from "../src/fleet-manager.js";
import { outboundHandlers } from "../src/outbound-handlers.js";
import { handleSettingsRequest } from "../src/settings-api.js";
import { getEffectiveInstanceDefaults } from "../src/config.js";
import { prepareSettingsEffect } from "../src/settings-effect.js";
import { InstanceProvenance, INSTANCE_PROVENANCE_FILE } from "../src/instance-provenance.js";

const dirs: string[] = [];
const managers: FleetManager[] = [];
beforeEach(() => { FakeProbeWorker.reset(); FakeProbeWorker.answer = () => null; });
afterEach(() => {
  for (const fm of managers.splice(0)) (fm as unknown as { stopCliEnvProbes(): void }).stopCliEnvProbes();
  vi.restoreAllMocks();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const temp = (prefix: string) => { const d = mkdtempSync(join(tmpdir(), prefix)); dirs.push(d); return d; };

/** lead and other may create agents; admin is General. `extra` adds instances. */
function fleet(extra: Record<string, Record<string, unknown>> = {}, dataDir = temp("agend-4372-fleet-")) {
  const configPath = join(dataDir, "fleet.yaml");
  if (!existsSync(configPath)) {
    writeFileSync(configPath, yaml.dump({ instances: {
      lead: { working_directory: temp("agend-4372-w-"), tool_set: "coordinator" },
      other: { working_directory: temp("agend-4372-w-"), tool_set: "coordinator" },
      admin: { working_directory: temp("agend-4372-w-"), general_topic: true },
      ...extra,
    } }));
  }
  const fm = new FleetManager(dataDir); managers.push(fm);
  fm.loadConfig(configPath);
  vi.spyOn(fm, "createForumTopic").mockResolvedValue("901" as never);
  vi.spyOn(fm.lifecycle, "start").mockResolvedValue(undefined);
  vi.spyOn(fm.lifecycle, "stop").mockResolvedValue(undefined);
  vi.spyOn(fm, "connectIpcToInstance").mockResolvedValue(undefined);
  const call = async (tool: string, args: Record<string, unknown>, caller: string) => {
    let result: any, error: string | undefined;
    await outboundHandlers.get(tool)!(fm as never, args, (r, e) => { result = r; error = e; }, { instanceName: caller } as any);
    return { result, error };
  };
  const create = async (caller: string, args: Record<string, unknown> = {}) => {
    const out = await call("create_instance", { directory: temp("agend-4372-kid-"), ...args }, caller);
    expect(out.error).toBeUndefined();
    return out.result.name as string;
  };
  const saved = () => (yaml.load(readFileSync(configPath, "utf8")) as { instances: Record<string, Record<string, unknown>> }).instances;
  const ledgerFile = () => JSON.parse(readFileSync(join(dataDir, INSTANCE_PROVENANCE_FILE), "utf8")) as Record<string, unknown>;
  return { fm, call, create, saved, ledgerFile, dataDir, configPath };
}
const denied = (caller: string) => `delete_instance denied: '${caller}' may delete only itself and the agents it created (General may delete any)`;
/** Makes the ledger's file writes fail (or work again). */
const failLedgerWrites = (fm: FleetManager, fail: boolean) => {
  const p = fm.instanceProvenance as unknown as { write: unknown; realWrite?: unknown };
  p.realWrite ??= p.write;
  p.write = fail ? () => { throw new Error("EIO: disk full"); } : p.realWrite;
};

describe("delete_instance: the agent itself, General, or the agent that created it", () => {
  it("the creator deletes its child; a sibling is denied; General and the agent itself still may", async () => {
    const f = fleet();
    const [k1, k2, k3] = [await f.create("lead"), await f.create("lead"), await f.create("lead")];
    expect((await f.call("delete_instance", { name: k1 }, "other")).error).toBe(denied("other"));
    expect(f.saved()[k1]).toBeDefined();
    expect((await f.call("delete_instance", { name: k1 }, "lead")).error).toBeUndefined();
    expect((await f.call("delete_instance", { name: k2 }, "admin")).error).toBeUndefined();
    expect((await f.call("delete_instance", { name: k3 }, k3)).error).toBeUndefined();
    expect(Object.keys(f.saved()).filter(n => [k1, k2, k3].includes(n))).toEqual([]);
  });

  it("a creator's own creator is not the grandchild's creator", async () => {
    const f = fleet();
    const kid = await f.create("lead");
    f.fm.fleetConfig!.instances[kid]!.tool_set = "coordinator";
    const grandkid = await f.create(kid);
    expect((await f.call("delete_instance", { name: grandkid }, "lead")).error).toBe(denied("lead"));
    expect((await f.call("delete_instance", { name: grandkid }, kid)).error).toBeUndefined();
  });

  it("deploy_template's caller is the deployed agents' creator", async () => {
    const f = fleet();
    f.fm.fleetConfig!.templates = { pair: { instances: { a: { working_directory: temp("agend-4372-t-") } } } } as never;
    const out = await f.call("deploy_template", { template: "pair", name: "d1", directory: temp("agend-4372-d-") }, "lead");
    expect(out.error).toBeUndefined();
    const deployed = Object.keys(f.fm.fleetConfig!.instances).find(n => f.fm.fleetConfig!.instances[n]!.tags?.includes("deployment:d1"))!;
    expect(f.fm.instanceProvenance.isCreator("lead", deployed)).toBe(true);
    expect((await f.call("delete_instance", { name: deployed }, "other")).error).toBe(denied("other"));
  });

  it("created_by, deployed_by or a nonce in fleet.yaml or the arguments grants nothing", async () => {
    const f = fleet({ planted: { working_directory: temp("agend-4372-w-"), created_by: "other", deployed_by: "other" } });
    expect((await f.call("delete_instance", { name: "planted" }, "other")).error).toBe(denied("other"));
    const kid = await f.create("lead", { created_by: "other" });
    expect((await f.call("delete_instance", { name: kid }, "other")).error).toBe(denied("other"));
    expect(f.saved()[kid]!.created_by).toBeUndefined();
  });
});

describe("a reused name brings no authority (Fable's conditions 1 and 2)", () => {
  it("delete removal: a creator deleted, then an agent added under its name, is not the old child's creator, even when the ledger write failed at the delete", async () => {
    const f = fleet();
    const kid = await f.create("lead");
    const leadDir = f.fm.fleetConfig!.instances.lead!.working_directory;
    failLedgerWrites(f.fm, true);
    expect((await f.call("delete_instance", { name: "lead" }, "admin")).error).toBeUndefined();
    expect(f.fm.instanceProvenance.get("lead")).toBeUndefined();
    failLedgerWrites(f.fm, false);
    f.fm.fleetConfig!.instances.lead = { working_directory: leadDir, tool_set: "coordinator" } as never;
    f.fm.saveFleetConfig();
    expect((await f.call("delete_instance", { name: kid }, "lead")).error).toBe(denied("lead"));
    // The file was written again at the next change: a restart doesn't bring the old record back.
    expect(Object.keys(f.ledgerFile())).not.toContain("lead");
    const again = fleet({}, f.dataDir);
    expect(again.fm.instanceProvenance.isCreator("lead", kid)).toBe(false);
    expect((await again.call("delete_instance", { name: kid }, "lead")).error).toBe(denied("lead"));
  });

  it("nonce compare: an agent named as the creator, with another nonce, is not the creator", () => {
    const p = new InstanceProvenance(join(temp("agend-4372-p-"), INSTANCE_PROVENANCE_FILE));
    p.recordChild("kid", "lead");
    expect(p.isCreator("lead", "kid")).toBe(true);
    p.forget("lead");
    p.recordChild("other-kid", "lead");   // lead gets a fresh nonce
    expect(p.get("kid")).toMatchObject({ created_by: "lead" });
    expect(p.isCreator("lead", "kid")).toBe(false);
    expect(p.isCreator("lead", "other-kid")).toBe(true);
    expect(p.isCreator("other", "kid")).toBe(false);
    expect(p.isCreator("kid", "kid")).toBe(false);
  });

  it("creation reset: a name added to the config loses whatever record it had", () => {
    const p = new InstanceProvenance(join(temp("agend-4372-p-"), INSTANCE_PROVENANCE_FILE));
    p.recordChild("kid", "lead");
    p.configChanged({ instances: { kid: {} } }, { instances: { kid: {}, lead: {} } });
    expect(p.get("lead")).toBeUndefined();
    expect(p.isCreator("lead", "kid")).toBe(false);
    p.recordChild("kid2", "lead");
    p.configChanged({ instances: { lead: {}, kid2: {} } }, { instances: { lead: {} } });
    expect(p.get("kid2")).toBeUndefined();
    expect(p.get("lead")).toBeDefined();
  });

  it("startup reconcile: a record whose agent isn't in fleet.yaml goes, in memory and in the file", async () => {
    const f = fleet();
    const kid = await f.create("lead");
    expect(Object.keys(f.ledgerFile())).toEqual(expect.arrayContaining(["lead", kid]));
    const doc = yaml.load(readFileSync(f.configPath, "utf8")) as { instances: Record<string, unknown> };
    delete doc.instances.lead;
    writeFileSync(f.configPath, yaml.dump(doc));
    const again = fleet({}, f.dataDir);
    expect(again.fm.instanceProvenance.get("lead")).toBeUndefined();
    expect(Object.keys(again.ledgerFile())).not.toContain("lead");
    expect(again.fm.instanceProvenance.get(kid)).toMatchObject({ created_by: "lead" });
  });

  it("a reload drops the record of an agent added by hand under a removed name", async () => {
    const f = fleet();
    const kid = await f.create("lead");
    const doc = yaml.load(readFileSync(f.configPath, "utf8")) as { instances: Record<string, unknown> };
    const lead = doc.instances.lead;
    delete doc.instances.lead;
    writeFileSync(f.configPath, yaml.dump(doc));
    f.fm.loadConfig(f.configPath);
    doc.instances.lead = lead;
    writeFileSync(f.configPath, yaml.dump(doc));
    f.fm.loadConfig(f.configPath);
    expect(f.fm.instanceProvenance.isCreator("lead", kid)).toBe(false);
  });

  it("a failed record write at create leaves the child with no creator; the create still stands, logged", async () => {
    const f = fleet();
    const warn = vi.spyOn(f.fm.logger, "warn");
    failLedgerWrites(f.fm, true);
    const kid = await f.create("lead");
    expect(f.saved()[kid]).toBeDefined();
    expect(f.fm.instanceProvenance.get(kid)).toBeUndefined();
    expect(f.fm.instanceProvenance.get("lead")).toBeUndefined();
    expect(warn).toHaveBeenCalledWith(expect.anything(), "instance provenance not saved");
    failLedgerWrites(f.fm, false);
    expect((await f.call("delete_instance", { name: kid }, "lead")).error).toBe(denied("lead"));
  });

  it("an unreadable ledger file: nobody is anyone's creator", async () => {
    const f = fleet();
    const kid = await f.create("lead");
    writeFileSync(join(f.dataDir, INSTANCE_PROVENANCE_FILE), "{ not json");
    const again = fleet({}, f.dataDir);
    expect((await again.call("delete_instance", { name: kid }, "lead")).error).toBe(denied("lead"));
  });
});

describe("replace_instance (Fable's condition 3)", () => {
  const replaceable = (f: ReturnType<typeof fleet>, name: string) =>
    (f.fm.lifecycle as unknown as { daemons: Map<string, unknown> }).daemons.set(name, { collectHandoverContext: () => "" });

  it("the replacement is not the old agent: it loses its record, and so its authority over the old one's children", async () => {
    const f = fleet();
    const kid = await f.create("lead");
    replaceable(f, "lead");
    let result: unknown;
    await f.fm.lifecycle.handleReplace({ name: "lead", reason: "test" }, (value) => { result = value; });
    expect(result).toMatchObject({ success: true, new_name: "lead" });
    expect(f.fm.instanceProvenance.get("lead")).toBeUndefined();
    expect((await f.call("delete_instance", { name: kid }, "lead")).error).toBe(denied("lead"));
  });

  it("rollback restore: a replace that fails puts the record back, so the agent is still its children's creator", async () => {
    const f = fleet();
    const kid = await f.create("lead");
    const before = f.fm.instanceProvenance.get("lead");
    replaceable(f, "lead");
    vi.spyOn(f.fm.lifecycle, "start").mockRejectedValueOnce(new Error("spawn failed"));
    let error: string | undefined;
    await f.fm.lifecycle.handleReplace({ name: "lead", reason: "test" }, (_value, err) => { error = err; });
    expect(error).toMatch(/Failed to replace instance/);
    expect(f.fm.instanceProvenance.get("lead")).toEqual(before);
    expect((await f.call("delete_instance", { name: kid }, "lead")).error).toBeUndefined();
  });
});

function settingsRequest(fm: FleetManager, path: string, method: string, body: Record<string, unknown>): Promise<{ status: number; body: any }> {
  return new Promise((resolve, reject) => {
    const req = new EventEmitter() as EventEmitter & { method: string; destroy(): void };
    req.method = method; req.destroy = () => undefined;
    let status = 0;
    const res = { writeHead(code: number) { status = code; }, end(payload: string) { resolve({ status, body: JSON.parse(payload) }); } };
    try {
      expect(handleSettingsRequest(req as never, res as never, new URL(`http://localhost${path}`), fm as unknown as Parameters<typeof handleSettingsRequest>[3])).toBe(true);
      queueMicrotask(() => { req.emit("data", Buffer.from(JSON.stringify(body))); req.emit("end"); });
    } catch (err) { reject(err); }
  });
}

describe("deployed_by: only deploy_template writes it (Fable's condition 4)", () => {
  it("Settings guard: an instance write can neither set nor change it; the rest of the write is saved", async () => {
    const f = fleet({ dep: { working_directory: temp("agend-4372-w-"), deployed_by: "lead", tags: ["deployment:d1"] } });
    expect((await settingsRequest(f.fm, "/api/settings/fleet/instances/other", "PATCH", { description: "x", deployed_by: "other" })).status).toBe(200);
    expect((await settingsRequest(f.fm, "/api/settings/fleet/instances/dep", "PATCH", { description: "y", deployed_by: "other" })).status).toBe(200);
    expect(f.fm.fleetConfig!.instances.other).toMatchObject({ description: "x" });
    expect(f.fm.fleetConfig!.instances.other!.deployed_by).toBeUndefined();
    expect(f.fm.fleetConfig!.instances.dep).toMatchObject({ description: "y", deployed_by: "lead" });
    expect(f.saved().other!.deployed_by).toBeUndefined();
    expect(f.saved().dep!.deployed_by).toBe("lead");
    expect((await f.call("teardown_deployment", { name: "d1" }, "other")).error).toMatch(/^teardown_deployment denied: only the agent that deployed "d1", or General/);
  });

  it("a change held for confirmation shows and carries only what the person changed, never deployed_by", () => {
    const config = { defaults: {}, instances: { dep: { working_directory: "/w/dep", deployed_by: "lead" }, keep: { working_directory: "/w/keep" } } };
    for (const name of ["keep", "dep"]) {
      const effect = prepareSettingsEffect("PATCH", `/api/settings/fleet/instances/${name}`, { skipPermissions: true, deployed_by: "other" }, { config: structuredClone(config) as any, classic: {} });
      expect(effect.diff!.summary).toEqual([`PATCH /api/settings/fleet/instances/${name}`, `fleet.instances.${name}.skipPermissions: absent → true`]);
    }
  });

  it("a new agent made in Settings gets none", async () => {
    const f = fleet();
    expect((await settingsRequest(f.fm, "/api/settings/fleet/instances", "POST", { name: "fresh", working_directory: temp("agend-4372-w-"), deployed_by: "other" })).status).toBe(200);
    expect(f.fm.fleetConfig!.instances.fresh).toBeDefined();
    expect(f.fm.fleetConfig!.instances.fresh!.deployed_by).toBeUndefined();
    expect(f.saved().fresh!.deployed_by).toBeUndefined();
  });

  it("round trip: the entry as GET returns it, PATCHed back, saves unchanged", async () => {
    const f = fleet({ dep: { working_directory: temp("agend-4372-w-"), deployed_by: "lead", tags: ["deployment:d1"] } });
    const got = await settingsRequest(f.fm, "/api/settings/fleet", "GET", {});
    expect(got.status).toBe(200);
    const entry = (got.body.instances ?? got.body.fleet?.instances).dep;
    expect(entry.deployed_by).toBe("lead");
    const before = readFileSync(f.configPath, "utf8");
    const out = await settingsRequest(f.fm, "/api/settings/fleet/instances/dep", "PATCH", entry);
    expect(out.status).toBe(200);
    expect(f.saved().dep).toEqual(yaml.load(before) && (yaml.load(before) as any).instances.dep);
  });

  it("is never a fleet default: Settings does not save it, and one in fleet.yaml reaches no agent", async () => {
    const f = fleet();
    expect((await settingsRequest(f.fm, "/api/settings/fleet/defaults", "PUT", { deployed_by: "other" })).status).toBe(200);
    expect((yaml.load(readFileSync(f.configPath, "utf8")) as any).defaults?.deployed_by).toBeUndefined();
    expect((getEffectiveInstanceDefaults({ deployed_by: "other" } as never) as Record<string, unknown>).deployed_by).toBeUndefined();
  });

  it("update_instance_config can't set it", async () => {
    const f = fleet();
    await f.call("update_instance_config", { name: "other", config: { deployed_by: "admin" } }, "admin");
    expect(f.fm.fleetConfig!.instances.other!.deployed_by).toBeUndefined();
    expect(f.saved().other!.deployed_by).toBeUndefined();
  });

  it("teardown is unchanged: the agents' creator who didn't deploy them can't tear them down", async () => {
    const f = fleet();
    const kid = await f.create("lead", { tags: ["deployment:d2"] });
    expect(f.fm.instanceProvenance.isCreator("lead", kid)).toBe(true);
    expect((await f.call("teardown_deployment", { name: "d2" }, "lead")).error).toMatch(/^teardown_deployment denied: AgEnD has no record of who deployed "d2"/);
    expect(f.saved()[kid]).toBeDefined();
  });
});
