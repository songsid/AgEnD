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

/** A promise the test settles by hand. */
function held<T>() { let release!: (v: T) => void; const promise = new Promise<T>(r => { release = r; }); return { promise, release }; }
/** A ledger on its own, with file writes that fail while `failing.on` is true. */
function ledger() {
  const failing = { on: false };
  const path = join(temp("agend-4372-p-"), INSTANCE_PROVENANCE_FILE);
  const p = new InstanceProvenance(path, undefined, ((file: string, data: string, opts: unknown) => {
    if (failing.on) throw new Error("EIO: disk full");
    writeFileSync(file, data, opts as never);
  }) as never);
  const onDisk = () => (existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {}) as Record<string, unknown>;
  return { p, failing, path, onDisk };
}
const replaceable = (f: ReturnType<typeof fleet>, name: string) =>
  (f.fm.lifecycle as unknown as { daemons: Map<string, unknown> }).daemons.set(name, { collectHandoverContext: () => "" });
const replace = async (f: ReturnType<typeof fleet>, name: string) => {
  replaceable(f, name);
  let result: unknown, error: string | undefined;
  await f.fm.lifecycle.handleReplace({ name, reason: "test" }, (value, err) => { result = value; error = err; });
  return { result, error };
};

describe("bound by nonce, not name (Fable's conditions 1 and 2; #5104 review)", () => {
  it("nonce compare: an agent named as the creator, with another nonce, is not the creator", () => {
    const { p } = ledger();
    expect(p.recordChild("kid", "lead", p.pin("lead")!)).toBe(true);
    expect(p.isCreator("lead", "kid")).toBe(true);
    p.forget("lead");
    p.recordChild("other-kid", "lead", p.pin("lead")!);   // lead gets a fresh nonce
    expect(p.get("kid")).toMatchObject({ created_by: "lead" });
    expect(p.isCreator("lead", "kid")).toBe(false);
    expect(p.isCreator("lead", "other-kid")).toBe(true);
    expect(p.isCreator("other", "kid")).toBe(false);
    expect(p.isCreator("kid", "kid")).toBe(false);
  });

  it("creation reset: a name a save adds or removes loses its record before the save is written", () => {
    const { p, onDisk } = ledger();
    p.recordChild("kid", "lead", p.pin("lead")!);
    p.beforeSave({ instances: { kid: {} } }, { instances: { kid: {}, lead: {} } });
    expect(p.get("lead")).toBeUndefined();
    expect(Object.keys(onDisk())).not.toContain("lead");
    expect(p.isCreator("lead", "kid")).toBe(false);
    p.recordChild("kid2", "lead", p.pin("lead")!);
    p.beforeSave({ instances: { lead: {}, kid2: {} } }, { instances: { lead: {} } });
    expect(p.get("kid2")).toBeUndefined();
    expect(Object.keys(onDisk())).not.toContain("kid2");
    expect(p.get("lead")).toBeDefined();
  });

  it("P2-1: a restart while ledger writes still fail through a removal and a same-name re-create gives the new agent nothing: the re-create is refused", async () => {
    const f = fleet();
    const kid = await f.create("lead");
    const lead = { ...f.fm.fleetConfig!.instances.lead! };
    failLedgerWrites(f.fm, true);
    expect((await f.call("delete_instance", { name: "lead" }, "admin")).error).toBeUndefined();
    expect(Object.keys(f.ledgerFile())).toContain("lead");                    // the removal wasn't written
    f.fm.fleetConfig!.instances.lead = lead as never;
    expect(() => f.fm.saveFleetConfig()).toThrow(/AgEnD couldn't write which agent created which, so the change isn't saved/);
    expect(f.saved().lead).toBeUndefined();
    // A restart, the writes still failing from the start: lead isn't in fleet.yaml, so the reconcile drops it from
    // memory, but the file keeps it, and a re-add is refused again.
    const saving = vi.spyOn(InstanceProvenance.prototype as unknown as { save(): boolean }, "save").mockReturnValue(false);
    const again = fleet({}, f.dataDir);
    expect(again.fm.instanceProvenance.get("lead")).toBeUndefined();
    expect(Object.keys(again.ledgerFile())).toContain("lead");
    again.fm.fleetConfig!.instances.lead = lead as never;
    expect(() => again.fm.saveFleetConfig()).toThrow(/the change isn't saved/);
    expect(again.saved().lead).toBeUndefined();
    saving.mockRestore();
    again.fm.saveFleetConfig();
    expect(Object.keys(again.ledgerFile())).not.toContain("lead");
    expect((await again.call("delete_instance", { name: kid }, "lead")).error).toBe(denied("lead"));
    expect((await fleet({}, f.dataDir).call("delete_instance", { name: kid }, "lead")).error).toBe(denied("lead"));
  });

  it("A: after a removal whose write failed, a re-add whose ledger write fails too is refused, though memory has no record", () => {
    const { p, failing, onDisk } = ledger();
    p.recordChild("kid", "lead", p.pin("lead")!);
    failing.on = true;
    p.beforeSave({ instances: { lead: {}, kid: {} } }, { instances: { kid: {} } });      // removal: best effort
    expect(p.get("lead")).toBeUndefined();
    expect(Object.keys(onDisk())).toContain("lead");
    expect(() => p.beforeSave({ instances: { kid: {} } }, { instances: { kid: {}, lead: {} } })).toThrow(/isn't saved/);
    failing.on = false;
    p.beforeSave({ instances: { kid: {} } }, { instances: { kid: {}, lead: {} } });
    expect(Object.keys(onDisk())).not.toContain("lead");
  });

  it("A: an unreadable file may hold any name: a re-add needs a successful write", () => {
    const { p, failing, path } = ledger();
    writeFileSync(path, "{ not json");
    failing.on = true;
    expect(() => p.beforeSave({ instances: {} }, { instances: { lead: {} } })).toThrow(/isn't saved/);
    failing.on = false;
    p.beforeSave({ instances: {} }, { instances: { lead: {} } });
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({});
  });

  it("B: a broken ledger refuses no ordinary save and no create of a name it never had", async () => {
    const f = fleet();
    failLedgerWrites(f.fm, true);
    f.fm.fleetConfig!.instances.other!.description = "edited";
    expect(() => f.fm.saveFleetConfig()).not.toThrow();
    expect(f.saved().other!.description).toBe("edited");
    const kid = await f.create("lead");
    expect(f.saved()[kid]).toBeDefined();
  });

  it("D: the admission pin is durable or absent: a failed mint creates the child with no creator, and no in-memory nonce", async () => {
    const f = fleet();
    const warn = vi.spyOn(f.fm.logger, "warn");
    failLedgerWrites(f.fm, true);
    const kid = await f.create("lead");
    expect(f.saved()[kid]).toBeDefined();
    expect(f.fm.instanceProvenance.get("lead")).toBeUndefined();
    expect(f.fm.instanceProvenance.get(kid)).toBeUndefined();
    expect(warn).toHaveBeenCalledWith(expect.anything(), "instance provenance not saved");
    failLedgerWrites(f.fm, false);
    expect((await f.call("delete_instance", { name: kid }, "lead")).error).toBe(denied("lead"));
  });

  it("a failed record write at the commit leaves the child with no creator; the create still stands", async () => {
    const f = fleet();
    const p = f.fm.instanceProvenance as unknown as { write: (...a: unknown[]) => void };
    const real = p.write; let writes = 0;
    p.write = (...a: unknown[]) => { if (++writes === 2) throw new Error("EIO: disk full"); real(...a); };   // 1: the pin, 2: the child
    const kid = await f.create("lead");
    expect(f.saved()[kid]).toBeDefined();
    expect(f.fm.instanceProvenance.get("lead")).toBeDefined();
    expect(f.fm.instanceProvenance.get(kid)).toBeUndefined();
    expect((await f.call("delete_instance", { name: kid }, "lead")).error).toBe(denied("lead"));
  });

  it("interruption between the config and ledger writes: a create whose record never got written has no creator after a restart", async () => {
    const f = fleet();
    vi.spyOn(f.fm.instanceProvenance, "recordChild").mockReturnValue(false);   // the process ends between the two writes
    const kid = await f.create("lead");
    const again = fleet({}, f.dataDir);
    expect(again.fm.instanceProvenance.get(kid)).toBeUndefined();
    expect((await again.call("delete_instance", { name: kid }, "lead")).error).toBe(denied("lead"));
  });

  it("interruption between the ledger and config writes: a replace whose drop was written, then cut off, leaves the agent with less authority, never more", async () => {
    const f = fleet();
    const kid = await f.create("lead");
    vi.spyOn(f.fm, "saveFleetConfig").mockImplementationOnce(() => { failLedgerWrites(f.fm, true); throw new Error("the process ends"); });
    expect((await replace(f, "lead")).error).toMatch(/Failed to replace instance/);
    const again = fleet({}, f.dataDir);
    expect(again.saved().lead).toBeDefined();
    expect((await again.call("delete_instance", { name: kid }, "lead")).error).toBe(denied("lead"));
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

  it("a reload drops the record of an agent re-added by hand, in memory and in the file", async () => {
    const f = fleet();
    const kid = await f.create("lead");
    const doc = yaml.load(readFileSync(f.configPath, "utf8")) as { instances: Record<string, unknown> };
    const lead = doc.instances.lead;
    delete doc.instances.lead;
    writeFileSync(f.configPath, yaml.dump(doc));
    failLedgerWrites(f.fm, true);
    f.fm.loadConfig(f.configPath);
    expect(Object.keys(f.ledgerFile())).toContain("lead");
    failLedgerWrites(f.fm, false);
    doc.instances.lead = lead;
    writeFileSync(f.configPath, yaml.dump(doc));
    f.fm.loadConfig(f.configPath);
    expect(Object.keys(f.ledgerFile())).not.toContain("lead");
    expect(fleet({}, f.dataDir).fm.instanceProvenance.isCreator("lead", kid)).toBe(false);
  });

  it("a missing ledger reads as no creator, never as a match: no file, or no ledger at all (a FleetManager with no dataDir)", async () => {
    const f = fleet();
    const kid = await f.create("lead");
    rmSync(join(f.dataDir, INSTANCE_PROVENANCE_FILE));
    const again = fleet({}, f.dataDir);
    expect((await again.call("delete_instance", { name: kid }, "lead")).error).toBe(denied("lead"));
    // No ledger at all: the creator check finds nothing to match.
    const noLedger = Object.create(again.fm, { instanceProvenance: { value: undefined } });
    let error: string | undefined;
    await outboundHandlers.get("delete_instance")!(noLedger as never, { name: kid }, (_r, e) => { error = e; }, { instanceName: "lead" } as never);
    expect(error).toBe(denied("lead"));
    expect(again.saved()[kid]).toBeDefined();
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
  it("the replacement is not the old agent: it loses its record durably, and so its authority over the old one's children", async () => {
    const f = fleet();
    const kid = await f.create("lead");
    expect((await replace(f, "lead")).result).toMatchObject({ success: true, new_name: "lead" });
    expect(f.fm.instanceProvenance.get("lead")).toBeUndefined();
    expect(Object.keys(f.ledgerFile())).not.toContain("lead");
    expect((await f.call("delete_instance", { name: kid }, "lead")).error).toBe(denied("lead"));
    expect((await fleet({}, f.dataDir).call("delete_instance", { name: kid }, "lead")).error).toBe(denied("lead"));
  });

  it("P2-1: a replace whose drop can't be written is refused before its save; the agent keeps its record", async () => {
    const f = fleet();
    const kid = await f.create("lead");
    failLedgerWrites(f.fm, true);
    expect((await replace(f, "lead")).error).toMatch(/AgEnD couldn't write which agent created which, so the agent isn't replaced/);
    failLedgerWrites(f.fm, false);
    expect((await f.call("delete_instance", { name: kid }, "lead")).error).toBeUndefined();
  });

  it("a rollback whose restore can't be written keeps no record in memory either: memory never grants more than the file", async () => {
    const f = fleet();
    const kid = await f.create("lead");
    vi.spyOn(f.fm.lifecycle, "start").mockImplementationOnce(async () => { failLedgerWrites(f.fm, true); throw new Error("spawn failed"); });
    expect((await replace(f, "lead")).error).toMatch(/Failed to replace instance/);
    expect(f.fm.instanceProvenance.get("lead")).toBeUndefined();
    expect((await f.call("delete_instance", { name: kid }, "lead")).error).toBe(denied("lead"));
  });

  it("rollback restore: a replace that fails puts the record back, so the agent is still its children's creator", async () => {
    const f = fleet();
    const kid = await f.create("lead");
    const before = f.fm.instanceProvenance.get("lead");
    vi.spyOn(f.fm.lifecycle, "start").mockRejectedValueOnce(new Error("spawn failed"));
    expect((await replace(f, "lead")).error).toMatch(/Failed to replace instance/);
    expect(f.fm.instanceProvenance.get("lead")).toEqual(before);
    expect((await f.call("delete_instance", { name: kid }, "lead")).error).toBeUndefined();
  });
});

describe("P2-2: a create credits the caller pinned at admission", () => {
  /** Topic creation held until the test releases it. */
  const holdTopics = (f: ReturnType<typeof fleet>) => {
    vi.spyOn(f.fm, "isWebOnlyFleet").mockReturnValue(false);
    const gates: Array<ReturnType<typeof held<string>>> = [];
    vi.spyOn(f.fm, "createForumTopic").mockImplementation(() => { const g = held<string>(); gates.push(g); return g.promise as never; });
    return gates;
  };
  const until = async (ok: () => boolean) => { for (let i = 0; i < 200 && !ok(); i++) await new Promise(r => setTimeout(r, 5)); expect(ok()).toBe(true); };

  it("a held create whose caller is replaced meanwhile credits nobody", async () => {
    const f = fleet();
    const gates = holdTopics(f);
    const creating = f.call("create_instance", { directory: temp("agend-4372-kid-") }, "lead");
    await until(() => gates.length === 1);
    expect((await replace(f, "lead")).result).toMatchObject({ success: true });
    gates[0]!.release(String(902));
    const { result, error } = await creating;
    expect(error).toBeUndefined();
    expect(f.fm.instanceProvenance.get(result.name)).toBeUndefined();
    expect((await f.call("delete_instance", { name: result.name }, "lead")).error).toBe(denied("lead"));
  });

  it("a held deploy_template member whose caller is replaced meanwhile credits nobody", async () => {
    const f = fleet();
    f.fm.fleetConfig!.templates = { pair: { instances: { a: { working_directory: temp("agend-4372-t-") } } } } as never;
    const gates = holdTopics(f);
    const deploying = f.call("deploy_template", { template: "pair", name: "d1", directory: temp("agend-4372-d-") }, "lead");
    await until(() => gates.length === 1);
    expect((await replace(f, "lead")).result).toMatchObject({ success: true });
    gates[0]!.release(String(903));
    expect((await deploying).error).toBeUndefined();
    const member = Object.keys(f.fm.fleetConfig!.instances).find(n => f.fm.fleetConfig!.instances[n]!.tags?.includes("deployment:d1"))!;
    expect(member).toBeDefined();
    expect(f.fm.instanceProvenance.get(member)).toBeUndefined();
    expect((await f.call("delete_instance", { name: member }, "lead")).error).toBe(denied("lead"));
  });
});

describe("P2-3: a creator delete is bound to the nonces it was granted on, up to its commit", () => {
  const holdPreflight = (f: ReturnType<typeof fleet>) => {
    const gate = held<void>(), entered = held<void>();
    vi.spyOn(f.fm.lifecycle, "refuseUncommittedWork").mockImplementationOnce(async () => { entered.release(); await gate.promise; });
    return { gate, entered };
  };

  it("a held creator delete whose same-name target is replaced meanwhile stops, and the replacement stays", async () => {
    const f = fleet();
    const kid = await f.create("lead");
    const { gate, entered } = holdPreflight(f);
    const deleting = f.call("delete_instance", { name: kid }, "lead");
    await entered.promise;
    expect((await replace(f, kid)).result).toMatchObject({ success: true });
    const stop = vi.mocked(f.fm.lifecycle.stop); stop.mockClear();
    gate.release();
    expect((await deleting).error).toMatch(/^delete_instance refused: .* changed while it was being deleted/);
    expect(f.saved()[kid]).toBeDefined();
    expect(stop).not.toHaveBeenCalledWith(kid, expect.anything());
  });

  it("a held creator delete whose caller is replaced meanwhile stops", async () => {
    const f = fleet();
    const kid = await f.create("lead");
    const { gate, entered } = holdPreflight(f);
    const deleting = f.call("delete_instance", { name: kid }, "lead");
    await entered.promise;
    expect((await replace(f, "lead")).result).toMatchObject({ success: true });
    gate.release();
    expect((await deleting).error).toMatch(/changed while it was being deleted/);
    expect(f.saved()[kid]).toBeDefined();
  });

  it("a held creator delete whose target is deleted, then re-created under its name by the same creator, stops: the grant was for the old agent", async () => {
    const f = fleet();
    const dir = temp("agend-4372-kid-");
    const kid = await f.create("lead", { directory: dir });
    const { gate, entered } = holdPreflight(f);
    const deleting = f.call("delete_instance", { name: kid }, "lead");
    await entered.promise;
    expect((await f.call("delete_instance", { name: kid }, "admin")).error).toBeUndefined();
    expect(await f.create("lead", { directory: dir })).toBe(kid);
    expect(f.fm.instanceProvenance.isCreator("lead", kid)).toBe(true);
    gate.release();
    expect((await deleting).error).toMatch(/changed while it was being deleted/);
    expect(f.saved()[kid]).toBeDefined();
  });

  it("a held creator delete of a worktree agent whose target is replaced meanwhile never stops it or touches its worktree", async () => {
    const f = fleet();
    const kid = await f.create("lead");
    f.fm.fleetConfig!.instances[kid]!.worktree_source = temp("agend-4372-src-");
    const lifecycle = f.fm.lifecycle as unknown as Record<string, (...a: unknown[]) => unknown>;
    const group = vi.spyOn(lifecycle, "agentProcessGroup").mockResolvedValue(null);
    const worktree = vi.spyOn(lifecycle, "removeWorktreeKeepingWork").mockResolvedValue(undefined);
    const { gate, entered } = holdPreflight(f);
    const deleting = f.call("delete_instance", { name: kid }, "lead");
    await entered.promise;
    expect((await replace(f, kid)).result).toMatchObject({ success: true });
    const stop = vi.mocked(f.fm.lifecycle.stop); stop.mockClear();
    gate.release();
    expect((await deleting).error).toMatch(/changed while it was being deleted/);
    expect(group).not.toHaveBeenCalled();
    expect(stop).not.toHaveBeenCalled();
    expect(worktree).not.toHaveBeenCalled();
    expect(f.saved()[kid]).toBeDefined();
  });

  it("a creator delete whose caller is replaced during the removal's own steps stops before the agent is stopped", async () => {
    const f = fleet();
    const kid = await f.create("lead");
    const gate = held<null>(), entered = held<void>();
    const lifecycle = f.fm.lifecycle as unknown as Record<string, (...a: unknown[]) => unknown>;
    vi.spyOn(lifecycle, "agentProcessGroup").mockImplementationOnce(async () => { entered.release(); return gate.promise; });
    const stop = vi.mocked(f.fm.lifecycle.stop);
    const deleting = f.call("delete_instance", { name: kid }, "lead");
    await entered.promise;
    expect((await replace(f, "lead")).result).toMatchObject({ success: true });
    stop.mockClear();
    gate.release(null);
    expect((await deleting).error).toMatch(/changed while it was being deleted/);
    expect(stop).not.toHaveBeenCalledWith(kid, expect.anything());
    expect(stop).not.toHaveBeenCalledWith(kid);
    expect(f.saved()[kid]).toBeDefined();
  });

  it("C: the last check is in the commit itself: a grant that ends right before it removes nothing", async () => {
    const f = fleet();
    const kid = await f.create("lead");
    const routing = (f.fm as unknown as { routing: { unregister(...a: unknown[]): unknown } }).routing;
    f.fm.fleetConfig!.instances[kid]!.topic_id = 904 as never;
    const real = routing.unregister.bind(routing);
    vi.spyOn(routing, "unregister").mockImplementation((...a: unknown[]) => { f.fm.instanceProvenance.forget(kid); return real(...a); });
    expect((await f.call("delete_instance", { name: kid }, "lead")).error).toMatch(/changed while it was being deleted/);
    expect(f.saved()[kid]).toBeDefined();
  });

  it("General and self deletes carry no grant", async () => {
    const f = fleet();
    const [k1, k2] = [await f.create("lead"), await f.create("lead")];
    const remove = vi.spyOn(f.fm, "removeInstanceAndTopic");
    expect((await f.call("delete_instance", { name: k1 }, "admin")).error).toBeUndefined();
    expect((await f.call("delete_instance", { name: k2 }, k2)).error).toBeUndefined();
    for (const [, authorization] of remove.mock.calls) expect((authorization as { stillGranted?: unknown }).stillGranted).toBeUndefined();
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
