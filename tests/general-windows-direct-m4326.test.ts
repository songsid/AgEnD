/**
 * M-4326: General's own Windows-agent requests apply at once. General has the fleet's direct authority over its agents
 * (M-2721); a Windows agent is one of them. Its create_instance (runtime "windows") and update_instance_config on a
 * Windows agent — tool_set included — run the same proposal, apply and SettingsExecution an admin's General card runs,
 * confirmed by General itself: no card is posted, and the answer is the outcome (applied, or why not), never "pending".
 * Another agent's request is unchanged: still pending for a fleet admin's card, and its tool_set still refused.
 * Real FleetManager, real settings store, real FleetWindowsRuntime; the adapters and the Windows CLI bridge are fakes.
 */
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FleetManager } from "../src/fleet-manager.js";
import { AccessManager } from "../src/channel/access-manager.js";
import { outboundHandlers } from "../src/outbound-handlers.js";
import { FleetWindowsRuntime } from "../src/fleet-windows-runtime.js";
import { WindowsAgents } from "../src/windows-agents.js";
import type { WindowsCliExecutor } from "../src/windows-cli.js";
import { WINDOWS_CONFIG_REFUSED, WINDOWS_TOOL_SET_REFUSED } from "../src/native-instance-registry.js";
import type { SettingsConfirmationStore } from "../src/settings-confirmation.js";

const fixtures: Array<{ dir: string; fm: FleetManager; any: any }> = [];
const meta = (instanceName: string) => ({ instanceName, requestId: undefined, fleetRequestId: undefined, senderSessionName: undefined }) as const;
const CREATE = { runtime: "windows", topic_name: "Repo", directory: "C:\\Work\\Repo", backend: "codex", sandbox: "workspace-write", model: "gpt-6.1-sol" };

afterEach(() => {
  for (const r of fixtures.splice(0)) {
    (r.fm as any).settingsGate().store.close();
    for (const p of r.any.pendingNonceButtons.values()) clearTimeout(p.timer);
    r.fm.stormWindow.shutdown(); r.fm.spawnGate.shutdown(); rmSync(r.dir, { recursive: true, force: true });
  }
  vi.unstubAllEnvs(); vi.restoreAllMocks();
});

/** Runs `hook` after the Windows profile is made and before its fleet identity is persisted. */
function afterProfile(hook: () => void): void {
  const original = WindowsAgents.prototype.create;
  vi.spyOn(WindowsAgents.prototype, "create").mockImplementation(async function (this: WindowsAgents, ...args: Parameters<WindowsAgents["create"]>) {
    const agent = await original.apply(this, args); hook(); return agent;
  });
}
function rig(options: { prepareHook?: () => void } = {}) {
  vi.stubEnv("AGEND_WINDOWS_CLI", "1");
  const dir = mkdtempSync(join(tmpdir(), "agend-m4326-")), fm = new FleetManager(dir), any = fm as any;
  const channels = [{ id: "a", type: "telegram", mode: "topic", group_id: "-100111", access: { mode: "open", allowed_users: ["a-F"] } }];
  fm.fleetConfig = { defaults: { backend: "codex" }, channels, instances: {
    general_a: { working_directory: dir, general_topic: true, channel_id: "a", topic_id: 1 },
    dev: { working_directory: dir, channel_id: "a", topic_id: 2 } } } as any;
  const adapter = Object.assign(new EventEmitter(), { id: "a", type: "telegram",
    notifyAlert: vi.fn(async (chatId: string, _alert: unknown, options: any) => ({ chatId, messageId: "a-prompt", threadId: options?.threadId })),
    editMessageRemoveButtons: vi.fn(async () => {}), sendText: vi.fn(async () => ({ chatId: "-100111", messageId: "reply" })) });
  fm.adapter = adapter as any; fm.adapters.set("a", adapter as any);
  fm.worlds.set("a", { id: "a", adapter, groupId: "-100111", channelConfig: channels[0], accessManager: new AccessManager(channels[0]!.access as any, join(dir, "a.json")) } as any);
  any.daemons.set("general_a", new EventEmitter()); any.daemons.set("dev", new EventEmitter()); any.adapterState.set("a", { status: "connected", retryCount: 0 });
  if (options.prepareHook) afterProfile(options.prepareHook);
  const bridge = { prepareWorkspace: vi.fn(async () => "C:\\Users\\Test\\Managed\\workspace"),
    start: vi.fn(() => { throw Error("Creation must not start any CLI"); }), get: () => null, hasActiveTask: () => false } as unknown as WindowsCliExecutor;
  const save = vi.fn();
  const runtime = new FleetWindowsRuntime({ owner: { dataDir: dir }, fleet: () => fm.fleetConfig, save, emit: vi.fn(), stopping: () => false,
    validateMachine: vi.fn(), machineAvailable: () => true }, { store: new WindowsAgents(dir, bridge), bridge });
  vi.spyOn(fm, "nativeInstanceRuntime").mockReturnValue(runtime);
  const create = vi.spyOn(runtime, "create"), update = vi.spyOn(runtime, "update");
  const store = (fm as any).settingsGate().store as SettingsConfirmationStore;
  const r = { dir, fm, any, adapter, runtime, save, create, update, store };
  fixtures.push(r); return r;
}
async function mcp(tool: "create_instance" | "update_instance_config", r: ReturnType<typeof rig>, args: Record<string, unknown>, caller = "general_a") {
  let result: unknown, error: string | null | undefined;
  await outboundHandlers.get(tool)!(r.fm as any, args, (res, err) => { result = res; error = err; }, meta(caller) as any);
  return { result: result as any, error };
}
const windowsNames = (r: ReturnType<typeof rig>) => Object.keys(r.fm.fleetConfig!.instances).filter(name => name.startsWith("windows-"));
/** Let a card that would be posted be posted (the store notifies on a microtask). */
const settle = () => new Promise(resolve => setTimeout(resolve, 20));

describe("M-4326: General's own Windows requests apply directly", () => {
  it("create_instance: applied at once, with its tool_set; no General card is posted, nothing is left pending", async () => {
    const r = rig();
    const out = await mcp("create_instance", r, { ...CREATE, tool_set: "worker" });
    expect(out.error).toBeFalsy();
    expect(out.result.state).toBe("applied");
    expect(out.result.message).toMatch(/^Applied: .*General's own authority; no confirmation was needed/);
    expect(out.result.message).not.toMatch(/pending|waiting/);
    const [name] = windowsNames(r);
    expect(out.result.name).toBe(name);
    expect(r.fm.fleetConfig!.instances[name!]).toMatchObject({ runtime: "windows", tool_set: "worker", native_sandbox: "workspace-write" });
    expect(r.create).toHaveBeenCalledOnce();
    expect(r.create.mock.calls[0]![2]).toBeDefined();                 // inside the store's SettingsExecution
    await settle();
    expect(r.any.pendingNonceButtons.size).toBe(0);
    expect(r.adapter.notifyAlert).not.toHaveBeenCalled();
    const view = r.store.inspect(out.result.request_id);
    expect(view).toMatchObject({ state: "applied", source: "agent_request", requested_by: "general\\_a" });
    expect(view!.outcome?.decided_by_label).toBe("general\\_a");
  });

  it("create_instance without a tool_set leaves the key out (the agent's default)", async () => {
    const r = rig();
    const out = await mcp("create_instance", r, CREATE);
    expect(out.result.state).toBe("applied");
    expect(Object.hasOwn(r.fm.fleetConfig!.instances[windowsNames(r)[0]!]!, "tool_set")).toBe(false);
  });

  it("an invalid tool_set (general included: role-derived, never written) is refused before anything is made", async () => {
    const r = rig();
    for (const tool_set of ["root", "general", "__proto__", 42]) {
      const out = await mcp("create_instance", r, { ...CREATE, tool_set });
      expect(out.result).toBeNull();
      expect(out.error).toMatch(/tool_set is not a tool profile/);
    }
    expect(r.create).not.toHaveBeenCalled(); expect(windowsNames(r)).toEqual([]);
  });

  it("update_instance_config: General sets a Windows agent's tool_set and description at once; tool_set alone works too", async () => {
    const r = rig();
    await mcp("create_instance", r, CREATE);
    const [name] = windowsNames(r);
    const both = await mcp("update_instance_config", r, { name, config: { tool_set: "standard", description: "Builds the repo" } });
    expect(both.error).toBeFalsy();
    expect(both.result.state).toBe("applied");
    expect(r.fm.fleetConfig!.instances[name!]).toMatchObject({ tool_set: "standard", description: "Builds the repo" });
    const only = await mcp("update_instance_config", r, { name, config: { tool_set: "minimal" } });
    expect(only.result.state).toBe("applied");
    expect(r.fm.fleetConfig!.instances[name!]!.tool_set).toBe("minimal");
    expect(r.update).toHaveBeenCalledTimes(2);
    await settle();
    expect(r.adapter.notifyAlert).not.toHaveBeenCalled();
    for (const tool_set of ["root", "general"]) {
      const bad = await mcp("update_instance_config", r, { name, config: { tool_set } });
      expect(bad.error).toMatch(/tool_set/);
    }
    // Past the handler too (its schema refuses first): the Windows request names only writable profiles.
    await expect(r.fm.requestWindowsConfig("general_a", name!, { tool_set: "general" })).rejects.toThrow(/tool_set is not a tool profile/);
    expect(r.fm.fleetConfig!.instances[name!]!.tool_set).toBe("minimal");
    // Fields beyond display_name, description, model and tool_set stay refused, for General too.
    const folder = await mcp("update_instance_config", r, { name, config: { working_directory: "C:\\Other" } });
    expect(folder.error).toBe(WINDOWS_CONFIG_REFUSED);
  });

  it("the Windows switch off: General's request is refused, nothing made", async () => {
    const r = rig(); vi.stubEnv("AGEND_WINDOWS_CLI", "0");
    const out = await mcp("create_instance", r, CREATE);
    expect(out.error).toMatch(/turned off/);
    expect(r.create).not.toHaveBeenCalled(); expect(windowsNames(r)).toEqual([]);
  });

  it("General's authority is asked throughout: no longer the General before the identity is written creates nothing", async () => {
    let r!: ReturnType<typeof rig>;
    // General moves to another instance mid-request: a General still exists, only this requester is no longer it.
    r = rig({ prepareHook: () => { const fleet = r.fm.fleetConfig!; fleet.instances.general_b = { ...fleet.instances.general_a!, general_topic: true }; fleet.instances.general_a!.general_topic = false; } });
    const out = await mcp("create_instance", r, CREATE);
    expect(out.result.state).not.toBe("applied");
    // Moving General is a configuration change, so the request's own baseline fence refuses it (the General fence
    // behind it is defence in depth: nothing takes General away without changing the configuration).
    expect(out.result.message).toMatch(/^Not applied: .*\(settings_execution_stale\)$/);
    expect(windowsNames(r)).toEqual([]);
    expect(r.save).not.toHaveBeenCalled();
  });
});

describe("M-4326: another agent's Windows request is unchanged", () => {
  it("create_instance stays pending for a fleet admin's General card; its tool_set is refused before anything", async () => {
    const r = rig(), forwarded = vi.spyOn(r.fm, "requestWindowsCreate");
    const refused = await mcp("create_instance", r, { ...CREATE, tool_set: "worker" }, "dev");
    expect(refused.error).toBe(WINDOWS_TOOL_SET_REFUSED);
    expect(forwarded).not.toHaveBeenCalled();                  // refused by the handler itself, not only by FleetManager
    const out = await mcp("create_instance", r, CREATE, "dev");
    expect(out.result.state).toBe("pending");
    expect(out.result.message).toContain("waiting for a fleet admin to confirm");
    await vi.waitFor(() => expect(r.any.pendingNonceButtons.size).toBe(1));
    expect(r.create).not.toHaveBeenCalled(); expect(windowsNames(r)).toEqual([]);
  });

  it("update_instance_config: a tool_set is refused (General-only, #814); the editor's fields stay pending", async () => {
    const r = rig();
    await mcp("create_instance", r, CREATE);
    const [name] = windowsNames(r);
    const refused = await mcp("update_instance_config", r, { name, config: { tool_set: "full" } }, "dev");
    expect(refused.error).toMatch(/tool_set can only be changed by an administrator/);
    const out = await mcp("update_instance_config", r, { name, config: { description: "x" } }, "dev");
    expect(out.result.state).toBe("pending");
    expect(r.update).not.toHaveBeenCalled();
    expect(r.fm.fleetConfig!.instances[name!]!.description ?? "").not.toBe("x");
  });

  it("FleetManager refuses another agent's tool_set even past the handler (defence in depth)", async () => {
    const r = rig();
    await expect(r.fm.requestWindowsCreate("dev", { ...CREATE, tool_set: "worker" })).rejects.toThrow(WINDOWS_TOOL_SET_REFUSED);
    await mcp("create_instance", r, CREATE);
    await expect(r.fm.requestWindowsConfig("dev", windowsNames(r)[0]!, { tool_set: "worker" })).rejects.toThrow(WINDOWS_TOOL_SET_REFUSED);
  });
});
