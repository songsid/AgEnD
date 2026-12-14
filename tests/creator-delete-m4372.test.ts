/**
 * M-4372: an agent may delete the agents it created. Which agent created which is written by the Fleet alone, on the
 * agents' own fleet.yaml entries (instance-provenance.ts, design B of the #5104 review): `agent_nonce`, and the
 * creator's name and nonce. Settings and an agent's config tools can't write them (FLEET_WRITTEN_INSTANCE_KEYS), so a
 * creator is bound by its nonce: a later agent under a removed or replaced creator's name gets none of its authority.
 * deployed_by (teardown's authority) is protected the same way. Real FleetManager; agent starts are stubbed.
 */
import { EventEmitter } from "node:events";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
import { isCreator, pinCreator, PROVENANCE_KEYS, stampChild } from "../src/instance-provenance.js";
import { authorizeExplicitInstanceRemoval, RemovalGrantEndedError, UncommittedWorktreeError } from "../src/instance-removal.js";
import { AgentSecretStore } from "../src/agent-secret-store.js";

const dirs: string[] = [];
const managers: FleetManager[] = [];
beforeEach(() => { FakeProbeWorker.reset(); FakeProbeWorker.answer = () => null; });
afterEach(() => {
  for (const fm of managers.splice(0)) (fm as unknown as { stopCliEnvProbes(): void }).stopCliEnvProbes();
  vi.restoreAllMocks();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const temp = (prefix: string) => { const d = mkdtempSync(join(tmpdir(), prefix)); dirs.push(d); return d; };
const NONCE = /^[0-9a-f]{32}$/;
const PLANTED = { agent_nonce: "a".repeat(32), created_by: "planter", creator_nonce: "b".repeat(32) };
/** A git repository to deploy from: a template's members each get a worktree on their own branch. */
function repo() {
  const dir = temp("agend-4372-repo-");
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: dir, stdio: "pipe" });
  execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "x"], { cwd: dir, stdio: "pipe" });
  return dir;
}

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
  const creatorOf = (caller: string, target: string) => isCreator(fm.fleetConfig?.instances, caller, target);
  const entry = (name: string) => fm.fleetConfig!.instances[name] as unknown as Record<string, unknown>;
  return { fm, call, create, saved, creatorOf, entry, dataDir, configPath };
}
const denied = (caller: string) => `delete_instance denied: '${caller}' may delete only itself and the agents it created (General may delete any)`;
const REFUSED = /^delete_instance refused: .* was replaced, or its creator was, while it was being deleted\. The delete stopped: /;

/** A promise the test settles by hand. */
function held<T>() { let release!: (v: T) => void; const promise = new Promise<T>(r => { release = r; }); return { promise, release }; }
const replaceable = (f: ReturnType<typeof fleet>, name: string) =>
  (f.fm.lifecycle as unknown as { daemons: Map<string, unknown> }).daemons.set(name, { collectHandoverContext: () => "" });
const replace = async (f: ReturnType<typeof fleet>, name: string) => {
  replaceable(f, name);
  let result: unknown, error: string | undefined;
  await f.fm.lifecycle.handleReplace({ name, reason: "test" }, (value, err) => { result = value; error = err; });
  return { result, error };
};

describe("M-4434: deleting an agent retires its secrets", () => {
  it("removes the partition and old forms before the same name is registered again", async () => {
    const f = fleet();
    const store = new AgentSecretStore(f.dataDir, "lead");
    store.put("example", "synthetic local value", { savedBy: "fixture" });
    const other = new AgentSecretStore(f.dataDir, "other");
    other.put("example", "different synthetic value", { savedBy: "fixture" });
    const person = { adapterId: "web", userId: "fixture", name: "Fixture" };
    const ask = f.fm.secretRequests().create({
      instance: "lead", name: "pending", replaces: false, person, place: { adapterId: "web", chatId: "lead" },
    });
    if ("refused" in ask) throw Error("fixture ask was refused");
    const dir = f.entry("lead").working_directory;
    expect((await f.call("delete_instance", { name: "lead" }, "admin")).error).toBeUndefined();
    expect(existsSync(store.directory)).toBe(false);
    expect((await settingsRequest(f.fm, "/api/settings/fleet/instances", "POST", { name: "lead", working_directory: dir })).status).toBe(200);
    expect(await f.fm.answerSecretRequest(ask.id, person, "synthetic late value")).toEqual({ refused: "gone" });
    expect(new AgentSecretStore(f.dataDir, "lead").list()).toEqual([]);
    expect(other.list().map(row => row.name)).toEqual(["example"]);
  });

  it("keeps secrets when a worktree check refuses deletion or saving the deletion fails", async () => {
    const f = fleet();
    const store = new AgentSecretStore(f.dataDir, "lead");
    store.put("example", "synthetic local value", { savedBy: "fixture" });
    const auth = authorizeExplicitInstanceRemoval("dashboard-confirmed");
    const refusal = new UncommittedWorktreeError("lead", String(f.entry("lead").working_directory), 1);
    vi.spyOn(f.fm.lifecycle, "refuseUncommittedWork").mockRejectedValueOnce(refusal);
    await expect(f.fm.removeInstance("lead", auth)).rejects.toBe(refusal);
    expect(store.list().map(row => row.name)).toEqual(["example"]);
    vi.spyOn(f.fm, "saveFleetConfig").mockImplementationOnce(() => { throw Error("fixture save failed"); });
    await expect(f.fm.removeInstance("lead", auth)).rejects.toThrow("fixture save failed");
    expect(f.saved().lead).toBeDefined();
    expect(store.use("example").fields.raw).toBe("synthetic local value");
  });
});

describe("M-4434: replace_instance management grants", () => {
  it("admits self, General and the creator, and preserves secrets during replacement", async () => {
    const f = fleet();
    const kid = await f.create("lead");
    const store = new AgentSecretStore(f.dataDir, kid);
    store.put("example", "synthetic local value", { savedBy: "fixture" });
    expect((await f.call("replace_instance", { name: kid }, "other")).error).toMatch(/^replace_instance denied:/);
    expect((await f.call("replace_instance", { name: "lead" }, "other")).error).toMatch(/^replace_instance denied:/);
    expect(f.fm.lifecycle.stop).not.toHaveBeenCalled();
    expect((await f.call("replace_instance", { name: kid }, "lead")).result).toMatchObject({ success: true });
    expect((await f.call("replace_instance", { name: "lead" }, "lead")).result).toMatchObject({ success: true });
    expect((await f.call("replace_instance", { name: "other" }, "admin")).result).toMatchObject({ success: true });
    expect(store.use("example").fields.raw).toBe("synthetic local value");
  });

  it("rechecks the creator after stop and leaves the target's files, entry and topic in place after a revoke", async () => {
    const f = fleet();
    const kid = await f.create("lead");
    const entry = f.entry(kid);
    const instanceDir = f.fm.getInstanceDir(kid);
    mkdirSync(instanceDir, { recursive: true });
    const marker = join(instanceDir, "keep.txt");
    writeFileSync(marker, "keep");
    const unregister = vi.spyOn(f.fm.routing, "unregister");
    vi.spyOn(f.fm.lifecycle, "stop").mockImplementationOnce(async () => { f.entry("lead").agent_nonce = "f".repeat(32); });
    const result = await f.call("replace_instance", { name: kid }, "lead");
    expect(result.error).toContain("The replacement stopped");
    expect(f.entry(kid)).toBe(entry);
    expect(readFileSync(marker, "utf8")).toBe("keep");
    expect(unregister).not.toHaveBeenCalled();
  });
});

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

  it("deploy_template's caller is every deployed agent's creator", async () => {
    const f = fleet();
    f.fm.fleetConfig!.templates = { pair: { instances: { a: {}, b: {} } } } as never;
    const out = await f.call("deploy_template", { template: "pair", name: "d1", directory: repo(), branch: "main" }, "lead");
    expect(out.error).toBeUndefined();
    const members = Object.keys(f.fm.fleetConfig!.instances).filter(n => f.fm.fleetConfig!.instances[n]!.tags?.includes("deployment:d1"));
    expect(members).toHaveLength(2);
    for (const m of members) expect(f.creatorOf("lead", m)).toBe(true);
    expect((await f.call("delete_instance", { name: members[0]! }, "other")).error).toBe(denied("other"));
  });

  it("the record is written with the create, in the same save, and holds after a restart", async () => {
    const f = fleet();
    const saves = vi.spyOn(f.fm, "saveFleetConfig");
    const kid = await f.create("lead");
    const onDisk = f.saved();
    expect(onDisk.lead!.agent_nonce).toMatch(NONCE);
    expect(onDisk[kid]).toMatchObject({ created_by: "lead", creator_nonce: onDisk.lead!.agent_nonce });
    expect(onDisk[kid]!.agent_nonce).toMatch(NONCE);
    expect(onDisk[kid]!.agent_nonce).not.toBe(onDisk.lead!.agent_nonce);
    // One save wrote both the child and its creator's nonce: nothing between them.
    expect(saves.mock.calls.length).toBe(1);
    const second = await f.create("lead");
    expect(f.saved()[second]!.creator_nonce).toBe(onDisk.lead!.agent_nonce);     // the caller's nonce is minted once
    const again = fleet({}, f.dataDir);
    expect((await again.call("delete_instance", { name: kid }, "lead")).error).toBeUndefined();
  });
});

describe("bound by nonce, not name (#5104 review)", () => {
  it("nonce compare: the creator named on a child, with another nonce (or none, or not a nonce), is not its creator", () => {
    const n = "c".repeat(32);
    const at = (lead: Record<string, unknown>, kid: Record<string, unknown>) => isCreator({ lead, kid } as never, "lead", "kid");
    expect(at({ agent_nonce: n }, { created_by: "lead", creator_nonce: n })).toBe(true);
    expect(at({ agent_nonce: "d".repeat(32) }, { created_by: "lead", creator_nonce: n })).toBe(false);
    expect(at({}, { created_by: "lead", creator_nonce: n })).toBe(false);
    expect(at({ agent_nonce: n }, { created_by: "lead" })).toBe(false);
    expect(at({ agent_nonce: n }, { created_by: "other", creator_nonce: n })).toBe(false);
    expect(at({ agent_nonce: "x" }, { created_by: "lead", creator_nonce: "x" })).toBe(false);
    expect(at({ agent_nonce: n.toUpperCase() }, { created_by: "lead", creator_nonce: n.toUpperCase() })).toBe(false);
    expect(isCreator({ lead: { agent_nonce: n, created_by: "lead", creator_nonce: n } } as never, "lead", "lead")).toBe(false);
    expect(isCreator(undefined, "lead", "kid")).toBe(false);
  });

  it("stampChild: drops what the child carried; credits only while the pinned entry keeps its nonce, the one it minted included", () => {
    const lead: Record<string, unknown> = {}, instances: Record<string, Record<string, unknown>> = { lead };
    const carried = () => ({ ...PLANTED });
    const none = carried();
    expect(stampChild(instances as never, none, null)).toBe(false);
    for (const k of PROVENANCE_KEYS) expect(none[k as keyof typeof none], k).toBeUndefined();
    const pin = pinCreator(instances as never, "lead")!;
    const first = carried();
    expect(stampChild(instances as never, first, pin)).toBe(true);           // mints lead's nonce
    expect(first).toMatchObject({ created_by: "lead", creator_nonce: lead.agent_nonce });
    lead.agent_nonce = "f".repeat(32);                                       // the same entry, another nonce
    const second = carried();
    expect(stampChild(instances as never, second, pin)).toBe(false);
    for (const k of PROVENANCE_KEYS) expect(second[k as keyof typeof second], k).toBeUndefined();
    const pinned = pinCreator(instances as never, "lead")!;                  // a pin taken with a nonce
    lead.agent_nonce = "9".repeat(32);
    expect(stampChild(instances as never, carried(), pinned)).toBe(false);
  });

  it("an agent with none of the keys, or only created_by, has no creator", async () => {
    const f = fleet({ planted: { working_directory: temp("agend-4372-w-"), created_by: "other", deployed_by: "other" } });
    expect((await f.call("delete_instance", { name: "planted" }, "other")).error).toBe(denied("other"));
  });

  it("the replacement is not the old agent: a fresh nonce, no creator, and no authority over the old one's children, also after a restart", async () => {
    const f = fleet();
    const kid = await f.create("lead");
    f.fm.fleetConfig!.instances[kid]!.tool_set = "coordinator";
    const grandkid = await f.create(kid);
    const oldKidNonce = f.entry(kid).agent_nonce;
    expect((await replace(f, kid)).result).toMatchObject({ success: true, new_name: kid });
    expect(f.entry(kid).agent_nonce).toMatch(NONCE);
    expect(f.entry(kid).agent_nonce).not.toBe(oldKidNonce);
    expect(f.entry(kid).created_by).toBeUndefined();
    expect(f.entry(kid).creator_nonce).toBeUndefined();
    expect(f.saved()[kid]!.agent_nonce).toBe(f.entry(kid).agent_nonce);
    expect(f.saved()[kid]!.created_by).toBeUndefined();
    expect((await f.call("delete_instance", { name: grandkid }, kid)).error).toBe(denied(kid));   // not its children's creator
    expect((await f.call("delete_instance", { name: kid }, "lead")).error).toBe(denied("lead"));   // nobody's child
    const again = fleet({}, f.dataDir);
    expect((await again.call("delete_instance", { name: grandkid }, kid)).error).toBe(denied(kid));
    expect((await again.call("delete_instance", { name: kid }, "lead")).error).toBe(denied("lead"));
  });

  it("a replaced creator has no authority over its predecessor's children", async () => {
    const f = fleet();
    const kid = await f.create("lead");
    expect((await replace(f, "lead")).result).toMatchObject({ success: true });
    expect((await f.call("delete_instance", { name: kid }, "lead")).error).toBe(denied("lead"));
  });

  it("rollback: a replace that fails restores the old entry, nonces included, so the agent is still its children's creator", async () => {
    const f = fleet();
    const kid = await f.create("lead");
    const before = { ...f.entry("lead") };
    vi.spyOn(f.fm.lifecycle, "start").mockRejectedValueOnce(new Error("spawn failed"));
    expect((await replace(f, "lead")).error).toMatch(/Failed to replace instance/);
    expect(f.entry("lead").agent_nonce).toBe(before.agent_nonce);
    expect(f.saved().lead!.agent_nonce).toBe(before.agent_nonce);
    expect((await f.call("delete_instance", { name: kid }, "lead")).error).toBeUndefined();
  });

  it("a creator removed, then re-made under its name, has none of the old one's authority", async () => {
    const f = fleet();
    const kid = await f.create("lead");
    const dir = f.entry("lead").working_directory as string;
    expect((await f.call("delete_instance", { name: "lead" }, "admin")).error).toBeUndefined();
    expect((await settingsRequest(f.fm, "/api/settings/fleet/instances", "POST", { name: "lead", working_directory: dir, tool_set: "coordinator" })).status).toBe(200);
    expect((await f.call("delete_instance", { name: kid }, "lead")).error).toBe(denied("lead"));
    const made = await f.create("lead");                                 // its own first create mints a new nonce
    expect(f.creatorOf("lead", made)).toBe(true);
    expect((await f.call("delete_instance", { name: kid }, "lead")).error).toBe(denied("lead"));
  });

  it("an entry the save didn't write (no fleet.yaml path) never grants: the dataDir-less FleetManager reads no creator", () => {
    const fm = Object.create(FleetManager.prototype) as FleetManager;
    expect(isCreator((fm as unknown as { fleetConfig?: { instances?: never } }).fleetConfig?.instances, "lead", "kid")).toBe(false);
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
    expect(f.entry(result.name).created_by).toBeUndefined();
    expect((await f.call("delete_instance", { name: result.name }, "lead")).error).toBe(denied("lead"));
  });

  it("(a) a deploy pins its caller once: a caller replaced between two members credits it with the first only", async () => {
    const f = fleet();
    f.fm.fleetConfig!.templates = { pair: { instances: { a: {}, b: {} } } } as never;
    // Member a is committed and starting; member b isn't admitted yet. Then lead is replaced.
    const gate = held<void>(), entered = held<void>();
    vi.mocked(f.fm.lifecycle.start).mockImplementationOnce(async () => { entered.release(); await gate.promise; });
    const deploying = f.call("deploy_template", { template: "pair", name: "d1", directory: repo(), branch: "main" }, "lead");
    await entered.promise;
    const oldLead = f.entry("lead").agent_nonce;
    expect((await replace(f, "lead")).result).toMatchObject({ success: true });
    gate.release();
    expect((await deploying).error).toBeUndefined();
    const [first, second] = ["a", "b"].map(role => Object.keys(f.fm.fleetConfig!.instances).find(n => f.fm.fleetConfig!.instances[n]!.tags?.includes(`role:${role}`))!);
    expect(f.entry(first!)).toMatchObject({ created_by: "lead", creator_nonce: oldLead });   // the old lead's
    expect(f.entry(second!).created_by).toBeUndefined();                     // pinned once: never the replacement's
    for (const m of [first!, second!]) expect((await f.call("delete_instance", { name: m }, "lead")).error).toBe(denied("lead"));
  });

  it("a create whose caller is replaced before its admission pin credits the replacement, never the old one", async () => {
    const f = fleet();
    expect((await replace(f, "lead")).result).toMatchObject({ success: true });
    const kid = await f.create("lead");
    expect(f.creatorOf("lead", kid)).toBe(true);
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
    expect((await deleting).error).toMatch(REFUSED);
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
    expect((await deleting).error).toMatch(REFUSED);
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
    expect(f.creatorOf("lead", kid)).toBe(true);
    gate.release();
    expect((await deleting).error).toMatch(REFUSED);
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
    expect((await deleting).error).toMatch(REFUSED);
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
    expect((await deleting).error).toMatch(REFUSED);
    expect(stop).not.toHaveBeenCalledWith(kid, expect.anything());
    expect(stop).not.toHaveBeenCalledWith(kid);
    expect(f.saved()[kid]).toBeDefined();
  });

  /** A schedule, a team place, a topic route and Hub consent for `name`, with spies on their clean-up. */
  const keepables = (f: ReturnType<typeof fleet>, name: string) => {
    f.fm.fleetConfig!.instances[name]!.topic_id = 905 as never;
    f.fm.fleetConfig!.teams = { crew: { members: [name, "other"] } } as never;
    const schedules = vi.fn(() => 1);
    (f.fm as unknown as { scheduler: unknown }).scheduler = { deleteByInstanceOrThread: schedules, list: () => [] };
    const hub = vi.spyOn(f.fm as unknown as { forgetHubAgentIncarnation(n: string, d: boolean): unknown }, "forgetHubAgentIncarnation");
    const routing = (f.fm as unknown as { routing: { unregister(...a: unknown[]): unknown } }).routing;
    const unrouted = vi.spyOn(routing, "unregister");
    return {
      cleaned: () => schedules.mock.calls.length > 0 && hub.mock.calls.some(c => c[0] === name),
      kept: () => {
        expect(schedules).not.toHaveBeenCalled();
        expect(f.fm.fleetConfig!.teams?.crew?.members).toEqual([name, "other"]);
        expect(hub).not.toHaveBeenCalledWith(name, expect.anything());
        expect(unrouted).not.toHaveBeenCalledWith(905, name);
      },
      gone: () => {
        expect(schedules).toHaveBeenCalledWith(name, "905");
        expect(f.fm.fleetConfig!.teams?.crew?.members).toEqual(["other"]);
        expect(hub).toHaveBeenCalledWith(name, true);
        expect(unrouted).toHaveBeenCalledWith(905, name);
      },
    };
  };

  it("C: the last check is in the commit itself: a grant that ends right before it removes nothing", async () => {
    const f = fleet();
    const kid = await f.create("lead");
    const ipcs = (f.fm as unknown as { instanceIpcClients: Map<string, unknown> }).instanceIpcClients;
    ipcs.set(kid, { close: async () => undefined, connected: false });
    const realDelete = ipcs.delete.bind(ipcs);
    // The caller gets another nonce (as a replace would give it) in the last synchronous step before the commit.
    vi.spyOn(ipcs, "delete").mockImplementation((k: string) => { if (k === kid) f.entry("lead").agent_nonce = "e".repeat(32); return realDelete(k); });
    const k = keepables(f, kid);
    expect((await f.call("delete_instance", { name: kid }, "lead")).error).toMatch(REFUSED);
    expect(f.saved()[kid]).toBeDefined();
    k.kept();                                                                // the clean-up runs only after that check
  });

  it("Prism r3 P2-2: a creator delete refused during the removal's own steps keeps the agent's schedules, team places, route and Hub consent", async () => {
    const f = fleet();
    const kid = await f.create("lead");
    const k = keepables(f, kid);
    const gate = held<null>(), entered = held<void>();
    const lifecycle = f.fm.lifecycle as unknown as Record<string, (...a: unknown[]) => unknown>;
    vi.spyOn(lifecycle, "agentProcessGroup").mockImplementationOnce(async () => { entered.release(); return gate.promise; });
    const deleting = f.call("delete_instance", { name: kid }, "lead");
    await entered.promise;
    f.entry("lead").agent_nonce = "e".repeat(32);                            // the creator is replaced meanwhile
    gate.release(null);
    expect((await deleting).error).toMatch(REFUSED);
    k.kept();
    expect(f.saved()[kid]).toBeDefined();
  });

  it("…and a creator delete that goes through removes all of them, in its commit", async () => {
    const f = fleet();
    const kid = await f.create("lead");
    const k = keepables(f, kid);
    expect((await f.call("delete_instance", { name: kid }, "lead")).error).toBeUndefined();
    k.gone();
    expect(f.saved()[kid]).toBeUndefined();
  });

  it("the refusal is the approved text, byte for byte", () => {
    expect(`delete_instance refused: ${new RemovalGrantEndedError("kid").message}.`).toBe("delete_instance refused: kid was replaced, or its creator was, while it was being deleted. The delete stopped: kid is still in the fleet, but it may be stopped, and its worktree may be removed (its branch and commits stay).");
  });

  it("(b) the worktree helper asks the grant at every check, the last right before rm: a grant ending at any of them keeps the worktree", async () => {
    const git = (cwd: string, ...a: string[]) => execFileSync("git", a, { cwd, stdio: "pipe" });
    const run = async (endsAt: number | null) => {
      const f = fleet();
      const source = temp("agend-4372-src-");
      git(source, "init", "-q", "-b", "main"); git(source, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "x");
      const path = join(temp("agend-4372-wt-"), "wt");
      git(source, "worktree", "add", "-q", "-b", "kid-br", path);
      f.fm.fleetConfig!.instances.kid = { working_directory: path, worktree_source: source } as never;
      let asked = 0;
      const authorization = authorizeExplicitInstanceRemoval("delete-instance-tool", { stillGranted: () => endsAt === null || asked++ < endsAt });
      const err = await f.fm.lifecycle.removeWorktreeKeepingWork("kid", undefined, null, authorization).then(async prepared => { await prepared?.finish(); return null; }, (e: unknown) => e);
      return { err, kept: existsSync(join(path, ".git")), asked };
    };
    const all = await run(null);
    expect(all.err).toBeNull();
    expect(all.kept).toBe(false);
    const count = (await run(Number.MAX_SAFE_INTEGER)).asked;
    expect(count).toBeGreaterThanOrEqual(5);
    for (const endsAt of [0, count - 1]) {
      const r = await run(endsAt);
      expect(r.err, `ends at check ${endsAt}`).toBeInstanceOf(RemovalGrantEndedError);
      expect(r.kept, `ends at check ${endsAt}`).toBe(true);
    }
  });

  it("the Windows branch asks the grant before and after the stop, and in the native removal's own predicate", async () => {
    const f = fleet();
    f.fm.fleetConfig!.instances.win = { runtime: "windows", working_directory: "C:\\w" } as never;
    const removed: Array<() => boolean> = [];
    vi.spyOn(f.fm as unknown as { nativeInstanceRuntime(): unknown }, "nativeInstanceRuntime").mockReturnValue({ remove: (_n: string, current: () => boolean) => { removed.push(current); } } as never);
    let granted = false;
    const auth = authorizeExplicitInstanceRemoval("delete-instance-tool", { stillGranted: () => granted });
    await expect(f.fm.removeInstance("win", auth)).rejects.toBeInstanceOf(RemovalGrantEndedError);
    expect(removed).toHaveLength(0);
    granted = true;
    await f.fm.removeInstance("win", auth);
    expect(removed).toHaveLength(1);
    expect(removed[0]!()).toBe(true);
    granted = false;
    expect(removed[0]!()).toBe(false);
  });

  it("a Windows pane agent: a grant that ends during its stop removes nothing", async () => {
    const f = fleet();
    f.fm.fleetConfig!.instances.pane = { runtime: "windows", native_adapter: "pane", working_directory: "C:\\p" } as never;
    const remove = vi.fn();
    vi.spyOn(f.fm as unknown as { nativeInstanceRuntime(): unknown }, "nativeInstanceRuntime").mockReturnValue({ remove } as never);
    let granted = true;
    let guarded = false;
    vi.spyOn(f.fm, "stopInstance").mockImplementation(async (_n, _t, guard) => {
      granted = false;
      try { guard?.(); } catch (err) { guarded = err instanceof RemovalGrantEndedError; throw err; }
      return { backgroundWorkEnded: true };
    });
    const auth = authorizeExplicitInstanceRemoval("delete-instance-tool", { stillGranted: () => granted });
    await expect(f.fm.removeInstance("pane", auth)).rejects.toBeInstanceOf(RemovalGrantEndedError);
    expect(remove).not.toHaveBeenCalled();
    expect(guarded).toBe(true);                                              // the queued stop itself asks it
  });

  it("stopInstance hands its guard to the lifecycle's queued stop", async () => {
    const f = fleet();
    const guard = (): void => undefined;
    await f.fm.stopInstance("other", undefined, guard);
    expect(vi.mocked(f.fm.lifecycle.stop)).toHaveBeenCalledWith("other", undefined, undefined, guard);
  });

  it("(b) a creator delete of a worktree agent hands its grant to the worktree helper", async () => {
    const f = fleet();
    const kid = await f.create("lead");
    f.fm.fleetConfig!.instances[kid]!.worktree_source = temp("agend-4372-src-");
    const lifecycle = f.fm.lifecycle as unknown as Record<string, (...a: unknown[]) => unknown>;
    vi.spyOn(lifecycle, "agentProcessGroup").mockResolvedValue(null);
    vi.spyOn(f.fm.lifecycle, "refuseUncommittedWork").mockResolvedValue(undefined);
    const grants: unknown[] = [];
    vi.spyOn(lifecycle, "removeWorktreeKeepingWork").mockImplementation(async (...a: unknown[]) => { grants.push((a[3] as { stillGranted?: unknown } | undefined)?.stillGranted); });
    expect((await f.call("delete_instance", { name: kid }, "lead")).error).toBeUndefined();
    expect(grants).toHaveLength(1);
    for (const g of grants) expect(typeof g).toBe("function");
  });

  // Prism r3 P2-1: the stop is queued behind the target's lifecycle transitions. A grant that ends while it waits stops
  // nothing: asked when the queued stop begins, before any of its side effects.
  for (const worktree of [false, true]) {
    it(`a creator delete whose grant ends while its stop waits in the target's queue never stops the target${worktree ? " (worktree agent: FleetManager's stop)" : ""}`, async () => {
      const f = fleet();
      const kid = await f.create("lead");
      if (worktree) f.fm.fleetConfig!.instances[kid]!.worktree_source = temp("agend-4372-src-");
      const lifecycle = f.fm.lifecycle as unknown as Record<string, (...a: unknown[]) => unknown>;
      vi.spyOn(lifecycle, "agentProcessGroup").mockResolvedValue(null);
      vi.spyOn(f.fm.lifecycle, "refuseUncommittedWork").mockResolvedValue(undefined);
      vi.spyOn(lifecycle, "removeWorktreeKeepingWork").mockResolvedValue(undefined);
      vi.mocked(f.fm.lifecycle.stop).mockRestore();                         // the real queued stop
      const stopped = vi.spyOn(lifecycle, "stopInTransition").mockResolvedValue(undefined);
      // Something else holds the target's queue (a restart, say) while the delete reaches its stop.
      const busy = held<void>();
      const holding = f.fm.lifecycle.runTransition(kid, () => busy.promise);
      const queued = held<void>();
      const realStop = f.fm.lifecycle.stop.bind(f.fm.lifecycle);
      vi.spyOn(f.fm.lifecycle, "stop").mockImplementation((...a: Parameters<typeof realStop>) => { if (a[0] === kid) queued.release(); return realStop(...a); });
      const deleting = f.call("delete_instance", { name: kid }, "lead");
      await queued.promise;
      f.entry("lead").agent_nonce = "e".repeat(32);                          // the creator is replaced meanwhile
      busy.release(); await holding;
      expect((await deleting).error).toMatch(REFUSED);
      expect(stopped).not.toHaveBeenCalledWith(kid, expect.anything(), expect.anything());
      expect(stopped.mock.calls.filter(c => c[0] === kid)).toEqual([]);
      expect(f.saved()[kid]).toBeDefined();
    });
  }

  it("Prism r4 P2-1: a grant that ends while the stop prepares (before its fence) never fences or closes the agent", async () => {
    const f = fleet();
    const kid = await f.create("lead");
    const lifecycle = f.fm.lifecycle as unknown as Record<string, (...a: unknown[]) => unknown> & { daemons: Map<string, unknown> };
    vi.spyOn(lifecycle, "agentProcessGroup").mockResolvedValue(null);
    vi.spyOn(f.fm.lifecycle, "refuseUncommittedWork").mockResolvedValue(undefined);
    vi.mocked(f.fm.lifecycle.stop).mockRestore();                         // the real stop
    const capture = held<null>(), capturing = held<void>();
    const daemon = {
      requestContextCallsRequired: () => true,
      captureRequestContextRetirement: () => { capturing.release(); return capture.promise; },
      fenceDeliveryWritesForStop: vi.fn(), stop: vi.fn(async () => undefined),
    };
    lifecycle.daemons.set(kid, daemon);
    const deleting = f.call("delete_instance", { name: kid }, "lead");
    await capturing.promise;                                                 // the stop has begun, the grant held then
    f.entry("lead").agent_nonce = "e".repeat(32);                            // the creator is replaced meanwhile
    capture.release(null);
    expect((await deleting).error).toMatch(REFUSED);
    expect(daemon.fenceDeliveryWritesForStop).not.toHaveBeenCalled();
    expect(daemon.stop).not.toHaveBeenCalled();
    expect(lifecycle.daemons.get(kid)).toBe(daemon);
    expect(f.saved()[kid]).toBeDefined();
  });

  it("Fable r4: a delete without a grant (General, the agent itself) cleans up before the removal begins, as before", async () => {
    for (const caller of ["admin", "self"]) {
      const f = fleet();
      const kid = await f.create("lead");
      const k = keepables(f, kid);
      const order: string[] = [];
      const stop = vi.mocked(f.fm.lifecycle.stop);
      stop.mockImplementation(async () => { order.push(k.cleaned() ? "stop after clean-up" : "stop before clean-up"); });
      expect((await f.call("delete_instance", { name: kid }, caller === "self" ? kid : caller)).error).toBeUndefined();
      k.gone();
      expect(order).toEqual(["stop after clean-up"]);
    }
  });

  it("Prism r4 P2-2: a creator delete that would discard a dirty worktree, whose Hub write is refused, discards nothing", async () => {
    const f = fleet();
    const kid = await f.create("lead");
    const source = repo(), path = join(temp("agend-4372-wt-"), "wt");
    execFileSync("git", ["worktree", "add", "-q", "-b", "kid-br", path], { cwd: source, stdio: "pipe" });
    writeFileSync(join(path, "work.txt"), "unsaved\n");
    Object.assign(f.fm.fleetConfig!.instances[kid]!, { working_directory: path, worktree_source: source });
    const lifecycle = f.fm.lifecycle as unknown as Record<string, (...a: unknown[]) => unknown>;
    vi.spyOn(lifecycle, "agentProcessGroup").mockResolvedValue(null);
    vi.spyOn(f.fm as unknown as { forgetHubAgentIncarnation(n: string, d: boolean): unknown }, "forgetHubAgentIncarnation")
      .mockImplementation(() => { throw new Error(`Hub consent for ${kid} could not be invalidated durably; refusing the change (EIO)`); });
    // Refused as before this change: the handler's error (thrown, as the base throws it).
    const failure = await f.call("delete_instance", { name: kid, discard_changes: true }, "lead").then(out => out.error, (err: Error) => err.message);
    expect(failure).toMatch(/Hub consent .* could not be invalidated durably/);
    expect(readFileSync(join(path, "work.txt"), "utf8")).toBe("unsaved\n");
    expect(f.saved()[kid]).toBeDefined();
  });

  it("past the discard a creator delete completes: a grant that ends after it no longer stops it", async () => {
    const f = fleet();
    const kid = await f.create("lead");
    const source = repo(), path = join(temp("agend-4372-wt-"), "wt");
    execFileSync("git", ["worktree", "add", "-q", "-b", "kid-br", path], { cwd: source, stdio: "pipe" });
    writeFileSync(join(path, "work.txt"), "unsaved\n");
    Object.assign(f.fm.fleetConfig!.instances[kid]!, { working_directory: path, worktree_source: source });
    const k = keepables(f, kid);
    const lifecycle = f.fm.lifecycle as unknown as Record<string, (...a: unknown[]) => unknown>;
    vi.spyOn(lifecycle, "agentProcessGroup").mockResolvedValue(null);
    const ipcs = (f.fm as unknown as { instanceIpcClients: Map<string, unknown> }).instanceIpcClients;
    ipcs.set(kid, { close: async () => undefined, connected: false });
    const realDelete = ipcs.delete.bind(ipcs);
    vi.spyOn(ipcs, "delete").mockImplementation((key: string) => { if (key === kid) f.entry("lead").agent_nonce = "e".repeat(32); return realDelete(key); });
    expect((await f.call("delete_instance", { name: kid, discard_changes: true }, "lead")).error).toBeUndefined();
    expect(existsSync(path)).toBe(false);
    expect(f.saved()[kid]).toBeUndefined();
    k.gone();
  });

  // Fable r4 (#3147): a deleted agent's Hub consent goes with it, durably before its entry; if that can't be made durable,
  // the delete is refused with the entry still there and saved unchanged. A creator delete (in the commit) and a delete
  // without a grant (up front).
  for (const caller of ["lead", "admin"]) {
    it(`a ${caller === "lead" ? "creator" : "General"} delete forgets the agent's Hub incarnation durably, and refuses when it can't`, async () => {
      for (const durable of [true, false]) {
        const f = fleet();
        const kid = await f.create("lead");
        const dir = join(f.dataDir, "hub-member"), file = join(dir, "agent-incarnations.json");
        mkdirSync(dir, { recursive: true, mode: 0o700 });
        const record0 = { id: "8d5e2c1a-4b7f-4c3e-9a2d-1f6b8e0c7a35", fp: "c".repeat(64) };
        writeFileSync(file, JSON.stringify({ [kid]: record0 }));
        const before = readFileSync(f.configPath, "utf8");
        if (!durable) chmodSync(dir, 0o500);                                 // neither the write nor the unlink can land
        try {
          const failure = await f.call("delete_instance", { name: kid }, caller).then(out => out.error, (err: Error) => err.message);
          if (durable) {
            expect(failure).toBeUndefined();
            const record = JSON.parse(readFileSync(file, "utf8"))[kid];
            expect(record.id).toBeUndefined();
            expect(record.retired.map((r: { id: string }) => r.id)).toEqual([record0.id]);
            expect(f.saved()[kid]).toBeUndefined();
          } else {
            expect(failure).toMatch(/Hub consent for .* could not be invalidated durably/);
            expect(f.fm.fleetConfig!.instances[kid]).toBeDefined();
            expect(readFileSync(f.configPath, "utf8")).toBe(before);
            expect(JSON.parse(readFileSync(file, "utf8"))[kid]).toEqual(record0);
          }
        } finally { chmodSync(dir, 0o700); }
      }
    });
  }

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
    expect(f.creatorOf("lead", kid)).toBe(true);
    expect((await f.call("teardown_deployment", { name: "d2" }, "lead")).error).toMatch(/^teardown_deployment denied: AgEnD has no record of who deployed "d2"/);
    expect(f.saved()[kid]).toBeDefined();
  });
});

describe("Fleet-written keys: only the Fleet writes them (Fable's B conditions 1, 3 and 6)", () => {
  const plantedIn = (e: Record<string, unknown> | undefined) => PROVENANCE_KEYS.filter(k => e?.[k] === (PLANTED as Record<string, unknown>)[k]);

  it("table: every input path drops all three keys, and the Fleet's own values are what stays", async () => {
    const f = fleet();
    const kid = await f.create("lead");
    const mine = { ...f.entry(kid) }, leadNonce = f.entry("lead").agent_nonce;
    let created = "";
    const paths: Array<[string, () => Promise<unknown>, () => Record<string, unknown> | undefined]> = [
      ["Settings PATCH", () => settingsRequest(f.fm, `/api/settings/fleet/instances/${kid}`, "PATCH", { description: "p", ...PLANTED }), () => f.entry(kid)],
      ["Settings POST (collection)", () => settingsRequest(f.fm, "/api/settings/fleet/instances", "POST", { name: "s1", working_directory: temp("agend-4372-w-"), ...PLANTED }), () => f.entry("s1")],
      ["Settings POST (named)", () => settingsRequest(f.fm, "/api/settings/fleet/instances/s2", "POST", { working_directory: temp("agend-4372-w-"), ...PLANTED }), () => f.entry("s2")],
      ["Settings defaults PUT", () => settingsRequest(f.fm, "/api/settings/fleet/defaults", "PUT", { ...PLANTED }), () => f.fm.fleetConfig!.defaults as Record<string, unknown>],
      ["update_instance_config", () => f.call("update_instance_config", { name: kid, config: { description: "u", ...PLANTED } }, "admin"), () => f.entry(kid)],
      ["update_fleet_defaults", () => f.call("update_fleet_defaults", { defaults: { ...PLANTED } }, "admin"), () => f.fm.fleetConfig!.defaults as Record<string, unknown>],
      ["create_instance arguments", async () => { created = await f.create("other", { ...PLANTED, created_by: "lead", creator_nonce: leadNonce }); }, () => f.entry(created)],
      ["replace_instance arguments", async () => { replaceable(f, "other"); await f.call("replace_instance", { name: "other", reason: "t", ...PLANTED }, "other"); }, () => f.entry("other")],
    ];
    for (const [what, run, read] of paths) {
      await run();
      expect(plantedIn(read()), what).toEqual([]);
      expect(plantedIn(f.saved()[kid]), what).toEqual([]);
    }
    expect(f.creatorOf("lead", kid)).toBe(true);
    for (const k of PROVENANCE_KEYS) expect(f.entry(kid)[k]).toBe(mine[k]);
    expect(f.entry(created).created_by).toBe("other");
    expect(f.creatorOf("lead", created)).toBe(false);
    expect(f.creatorOf("other", created)).toBe(false);                       // other was replaced since: a fresh nonce
    for (const n of ["s1", "s2"]) for (const k of PROVENANCE_KEYS) expect(f.entry(n)[k], `${n}.${k}`).toBeUndefined();
    const defaults = (yaml.load(readFileSync(f.configPath, "utf8")) as any).defaults ?? {};
    for (const k of PROVENANCE_KEYS) expect(defaults[k], `defaults.${k}`).toBeUndefined();
  });

  it("a fleet default naming a creator reaches no agent (getEffectiveInstanceDefaults drops all three)", async () => {
    const eff = getEffectiveInstanceDefaults({ ...PLANTED, deployed_by: "other" } as never) as Record<string, unknown>;
    for (const k of [...PROVENANCE_KEYS, "deployed_by"]) expect(eff[k], k).toBeUndefined();
    const dir = temp("agend-4372-fleet-");
    writeFileSync(join(dir, "fleet.yaml"), yaml.dump({ defaults: { ...PLANTED }, instances: {
      other: { working_directory: temp("agend-4372-w-"), tool_set: "coordinator", agent_nonce: PLANTED.creator_nonce },
      kid: { working_directory: temp("agend-4372-w-") },
      admin: { working_directory: temp("agend-4372-w-"), general_topic: true },
    } }));
    const f = fleet({}, dir);
    expect(f.entry("kid").created_by).toBeUndefined();
    expect((await f.call("delete_instance", { name: "kid" }, "other")).error).toBe(denied("other"));
  });

  it("a deploy_template member from a template carrying the keys gets the Fleet's own", async () => {
    const f = fleet();
    f.fm.fleetConfig!.templates = { one: { instances: { a: { ...PLANTED } } } } as never;
    expect((await f.call("deploy_template", { template: "one", name: "d9", directory: temp("agend-4372-d-") }, "lead")).error).toBeUndefined();
    const member = Object.keys(f.fm.fleetConfig!.instances).find(n => f.fm.fleetConfig!.instances[n]!.tags?.includes("deployment:d9"))!;
    expect(plantedIn(f.entry(member))).toEqual([]);
    expect(f.creatorOf("lead", member)).toBe(true);
  });

  it("condition 3: a stale entry sent back after a replace can't bring the old nonces back", async () => {
    const f = fleet();
    const kid = await f.create("lead");
    const got = await settingsRequest(f.fm, "/api/settings/fleet", "GET", {});
    const stale = (got.body.instances ?? got.body.fleet?.instances)[kid];
    expect((await replace(f, kid)).result).toMatchObject({ success: true });
    const fresh = f.entry(kid).agent_nonce;
    expect((await settingsRequest(f.fm, `/api/settings/fleet/instances/${kid}`, "PATCH", { ...stale, description: "late" })).status).toBe(200);
    expect(f.entry(kid)).toMatchObject({ description: "late", agent_nonce: fresh });
    expect(f.entry(kid).created_by).toBeUndefined();
    expect(f.saved()[kid]).toMatchObject({ agent_nonce: fresh });
    expect(f.saved()[kid]!.created_by).toBeUndefined();
    expect((await f.call("delete_instance", { name: kid }, "lead")).error).toBe(denied("lead"));
  });

  it("condition 3: a Settings write whose request was read before a replace commits the keys of the entry as it is at the commit", async () => {
    const f = fleet();
    const kid = await f.create("lead");
    const stale = { ...f.entry(kid) };
    // The body arrives only after the replace: commitInstance merges onto the live entry, and the keys are the live ones.
    const req = new EventEmitter() as EventEmitter & { method: string; destroy(): void };
    req.method = "PATCH"; req.destroy = () => undefined;
    const done = new Promise<number>(resolve => {
      let status = 0;
      const res = { writeHead(code: number) { status = code; }, end() { resolve(status); } };
      expect(handleSettingsRequest(req as never, res as never, new URL(`http://localhost/api/settings/fleet/instances/${kid}`), f.fm as never)).toBe(true);
    });
    expect((await replace(f, kid)).result).toMatchObject({ success: true });
    req.emit("data", Buffer.from(JSON.stringify({ ...stale, description: "held" }))); req.emit("end");
    expect(await done).toBe(200);
    expect(f.entry(kid).agent_nonce).not.toBe(stale.agent_nonce);
    expect(f.entry(kid).creator_nonce).toBeUndefined();
  });
});

it("S-376 keeps reception out of agent configuration, defaults, creation, replacement and templates", async () => {
  const { hubReception } = await import("../src/hub-secret-policy.js");
  const { AgentSecretStore } = await import("../src/agent-secret-store.js");
  const f = fleet();
  const proofs = () => ({ directProof: true, roomProof: true });
  vi.spyOn(f.fm, "hubSecretProofs").mockImplementation(proofs);
  const policy = (agent: string) => hubReception(new AgentSecretStore(f.dataDir, agent), proofs);
  const forged = { hub_reception: "rooms", hubReception: { mode: "rooms", version: 1 } };
  const child = await f.create("lead", forged);
  const first = policy(child).current()!;
  expect(first).toMatchObject({ version: 1, mode: "off" });
  expect(first.generation).not.toBe(f.entry(child).agent_nonce);
  await f.call("update_instance_config", { name: child, config: forged }, "admin");
  await f.call("update_fleet_defaults", { defaults: forged }, "admin");
  expect(policy(child).current()).toEqual(first);
  policy(child).update({ ...first, mode: "direct" }, () => true);
  expect((await replace(f, child)).result).toMatchObject({ success: true });
  const next = policy(child).current()!;
  expect(next.mode).toBe("off");
  expect(next.generation).not.toBe(first.generation);
  f.fm.fleetConfig!.templates = { one: { instances: { a: forged } } } as never;
  expect((await f.call("deploy_template", { template: "one", name: "s376", directory: temp("agend-s376-d-") }, "lead")).error).toBeUndefined();
  const member = Object.keys(f.fm.fleetConfig!.instances).find(n => f.fm.fleetConfig!.instances[n]!.tags?.includes("deployment:s376"))!;
  expect(policy(member).current()).toMatchObject({ mode: "off", version: 1 });
  expect(policy(member).current()?.generation).not.toBe(first.generation);
});

it("S-376 creates no secret partition for a new agent without delivery proof", async () => {
  const f = fleet();
  const child = await f.create("lead");
  const folder = join(f.dataDir, "agent-secrets", child);
  expect(existsSync(folder)).toBe(false);
  // A local-only partition still does not opt this agent into Hub settings.
  new AgentSecretStore(f.dataDir, child).put("local", "fixture", { savedBy: "owner" });
  expect((await replace(f, child)).result).toMatchObject({ success: true });
  expect(existsSync(join(folder, ".hub-reception.json"))).toBe(false);
});

it("S-376 refuses a replacement policy reset during an update trial", async () => {
  const { hubReception } = await import("../src/hub-secret-policy.js");
  const { t } = await import("../src/locale.js");
  const f = fleet();
  const proofs = () => ({ directProof: true, roomProof: false });
  vi.spyOn(f.fm, "hubSecretProofs").mockImplementation(proofs);
  const child = await f.create("lead");
  const policy = hubReception(new AgentSecretStore(f.dataDir, child), proofs);
  const enabled = policy.update({ ...policy.current()!, mode: "direct" }, () => true);
  (f.fm as any).updateTrial = { attemptId: "trial" };
  expect(() => f.fm.resetHubReception(child, { ...f.fm.fleetConfig!.instances[child]! })).toThrow(t("secret.updating"));
  expect(policy.current()).toEqual(enabled);
  const reset = vi.spyOn(f.fm, "resetHubReception");
  const result = await replace(f, child);
  expect(result.error).toBeTruthy();
  expect(reset.mock.results[0]).toMatchObject({ type: "throw", value: { message: t("secret.updating") } });
  expect(policy.current()).toEqual(enabled);
});
