/**
 * #3731, the adapter seam with `tmux` as the only adapter: the parts adapter-interface-phase0-3731.test.ts does not cover.
 *  - A Windows runtime agent takes no `cli_adapter` (it runs through its own `native_adapter`), and a native pane always builds tmux.
 *  - A Runtime switch never writes a fleet.yaml the new rule would refuse.
 *  - Health is asked of the adapter, and the request-context code reaches only a tmux runner.
 */
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("node:child_process", async original => ({ ...await original<typeof import("node:child_process")>(), spawn: () => { throw Error("No processes in adapter seam tests"); }, execFile: () => { throw Error("No CLI"); }, execFileSync: () => { throw Error("No CLI"); }, execSync: () => { throw Error("No CLI"); }, spawnSync: () => { throw Error("No CLI"); } }));
vi.mock("../src/logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn(), child() { return this; } }) }));
import { validateFleetConfig } from "../src/config-validator.js";
import { loadFleetConfigSource } from "../src/config.js";
import { adapterAfterRuntimeChange, runtimeConfigProblem, windowsAdapterProblem } from "../src/adapters/config.js";
import { NativeInstanceCreateArgs } from "../src/native-instance-input.js";
import { adapterConfigOf, selectAdapter } from "../src/adapters/select.js";
import { bindAdapter, processStatusOf, requestContextTmuxRunner } from "../src/adapters/registry.js";
import { TmuxAdapter, tmuxCapabilities } from "../src/adapters/tmux-adapter.js";
import type { CliAdapter, InstanceRunner } from "../src/adapters/types.js";
import { AgentRuntimeChanges, type AgentRuntimeChangeHost } from "../src/agent-runtime-change.js";
import { FleetManager } from "../src/fleet-manager.js";
import { TmuxManager } from "../src/tmux-manager.js";
import type { WindowsCliExecutor } from "../src/windows-cli.js";

const AGENT = "11111111-1111-4111-8111-111111111111";
const win = (extra: Record<string, unknown> = {}) => ({
  runtime: "windows", backend: "codex", native_adapter: "exec", native_agent_id: AGENT, native_sandbox: "workspace-write",
  working_directory: "C:\\work", ...extra,
});
const errors = (inst: Record<string, unknown>, backend?: string) =>
  validateFleetConfig({ defaults: backend ? { backend } : {}, instances: { w: inst } }).errors.map(e => e.path);

describe("a Windows runtime agent and cli_adapter", () => {
  it("the same agent without it validates (its native_adapter is untouched), for exec and pane", () => {
    expect(errors(win())).toEqual([]);
    expect(errors(win({ native_adapter: "pane" }))).toEqual([]);
  });
  it("is refused at validation, whatever its value, with the key named", () => {
    for (const value of ["tmux", "nonsense"]) expect(errors(win({ cli_adapter: value }))).toContain("instances.w.cli_adapter");
    expect(errors(win({ cli_adapter: "tmux", native_adapter: "pane" }))).toContain("instances.w.cli_adapter");
  });
  it("leaves an agent on this host alone: cli_adapter tmux still validates", () => {
    expect(validateFleetConfig({ instances: { h: { working_directory: "/tmp/h", cli_adapter: "tmux" } } }).errors).toEqual([]);
  });
  it("is refused by the loader, naming the key", () => {
    const base = `instances:\n  w:\n    runtime: windows\n    backend: codex\n    native_adapter: exec\n    native_agent_id: ${AGENT}\n    native_sandbox: workspace-write\n    working_directory: 'C:\\work'\n`;
    expect(() => loadFleetConfigSource(base + "    cli_adapter: tmux\n")).toThrow(/instances\.w\.cli_adapter: is not accepted for a Windows runtime agent/);
    expect(() => loadFleetConfigSource(base)).not.toThrow();
  });
  it("shares one rule: null and absent count as not set", () => {
    expect(windowsAdapterProblem({})).toBeNull();
    expect(windowsAdapterProblem({ cli_adapter: null })).toBeNull();
    expect(windowsAdapterProblem({ cli_adapter: "tmux" })?.key).toBe("cli_adapter");
  });
  it("has no place in the dashboard's create body for a Windows agent", () => {
    const body = { runtime: "windows", backend: "codex", directory: "C:\\work", topic_name: "w" };
    expect(NativeInstanceCreateArgs.safeParse(body).success).toBe(true);
    expect(NativeInstanceCreateArgs.safeParse({ ...body, cli_adapter: "tmux" }).success).toBe(false);
  });
});

describe("a native Windows pane always builds the tmux adapter", () => {
  const built = { runner: { on() {} } as never, backend: { getSessionId: () => null } };
  it("whatever cli_adapter the config carries, the pane's config selects tmux", () => {
    expect(adapterConfigOf({ cli_adapter: "nonsense" }, true).cli_adapter).toBeUndefined();
    expect(selectAdapter("codex", adapterConfigOf({ cli_adapter: "nonsense" }, true), { tmux: () => built }).id).toBe("tmux");
  });
  it("a host agent keeps its own choice (and an unsupported one is still refused)", () => {
    expect(adapterConfigOf({ cli_adapter: "nonsense" }, false).cli_adapter).toBe("nonsense");
    expect(() => selectAdapter("codex", adapterConfigOf({ cli_adapter: "nonsense" }, false), { tmux: () => built })).toThrow(/not supported yet/);
  });
});

describe("what a Runtime switch does to cli_adapter, as a rule", () => {
  it("windows drops it; a host agent keeps tmux; none stays none", () => {
    expect(adapterAfterRuntimeChange({ cli_adapter: "tmux", runtime: "windows", backend: "codex" })).not.toHaveProperty("cli_adapter");
    expect(adapterAfterRuntimeChange({ cli_adapter: "tmux", runtime: "wsl", backend: "codex" })).toMatchObject({ cli_adapter: "tmux" });
    expect(adapterAfterRuntimeChange({ runtime: "windows", backend: "codex" })).toEqual({ runtime: "windows", backend: "codex" });
  });
  it("judges a configuration the way the loader would", () => {
    expect(runtimeConfigProblem({ runtime: "windows", cli_adapter: "tmux" })).toMatch(/cli_adapter is not accepted for a Windows runtime agent/);
    expect(runtimeConfigProblem({ runtime: "wsl", cli_adapter: "nonsense" })).toMatch(/cli_adapter "nonsense" is not supported yet/);
    expect(runtimeConfigProblem({ runtime: "wsl", cli_adapter: "tmux" })).toBeNull();
    expect(runtimeConfigProblem({ runtime: "windows" })).toBeNull();
  });
});

describe("a switch whose result would not load is refused before anything is stopped or written", () => {
  const host = (prepared: Record<string, unknown>) => {
    const config = { working_directory: "/w", backend: "codex", cli_adapter: "tmux" } as any, discard = vi.fn(), save = vi.fn(), stopped = vi.fn(); let epoch = 0;
    const h: AgentRuntimeChangeHost = { config: () => config, defaults: () => ({ backend: "claude-code" }), generation: () => 0, epoch: () => epoch, idle: () => true,
      transition: async (_n, run) => run(async () => { epoch++; stopped(); }), prepare: async () => ({ config: { ...config, ...prepared } as any, discard }), closed: async () => true, fresh: () => () => {}, save, changed: () => {} };
    const service = new AgentRuntimeChanges(h);
    return { service, discard, save, stopped, input: () => ({ requestId: crypto.randomUUID(), expectedRevision: service.describe("agent-1").revision, runtime: "wsl" as const, backend: "codex", model: "", directory: "", sandbox: "read-only" as const, adapter: "exec" as const, startNewConversation: true as const }) };
  };
  it("a Windows agent that still names an adapter", async () => {
    const h = host({ runtime: "windows", cli_adapter: "tmux" });
    await expect(h.service.change("agent-1", h.input(), () => true)).rejects.toThrow(/cli_adapter is not accepted for a Windows runtime agent.*nothing was changed/);
    expect(h.save).not.toHaveBeenCalled(); expect(h.stopped).not.toHaveBeenCalled(); expect(h.discard).toHaveBeenCalled();
  });
  it("a result that loads is saved", async () => {
    const h = host({ backend: "claude-code" });
    await h.service.change("agent-1", h.input(), () => true);
    expect(h.save).toHaveBeenCalledOnce();
  });
});

describe("a host agent with cli_adapter tmux switched to Windows (the real fleet wiring)", () => {
  const a = "12345678-1234-4321-abcd-123456789012", b = "22345678-1234-4321-abcd-123456789012";
  const homes: Array<{ home: string; fm: FleetManager }> = [];
  beforeEach(() => { vi.stubEnv("AGEND_WINDOWS_CLI", "1"); vi.stubEnv("AGEND_REMOTE_RUNTIME", "1"); vi.spyOn(TmuxManager, "sessionExistsStrict").mockResolvedValue(false); });
  afterEach(() => {
    for (const { home, fm } of homes.splice(0)) { fm.stormWindow.shutdown(); fm.spawnGate.shutdown(); if (!resolve(home).startsWith(resolve(tmpdir()) + sep)) throw Error("Unsafe fixture cleanup"); rmSync(home, { recursive: true, force: true }); }
    vi.restoreAllMocks(); vi.unstubAllEnvs();
  });
  it("lands on native execution with cli_adapter removed, and the file still loads", async () => {
    const home = mkdtempSync(join(tmpdir(), "agend-adapter-switch-")); mkdirSync(join(home, "instances", "agent-1"), { recursive: true });
    const fm = new FleetManager(home), any = fm as any; homes.push({ home, fm });
    fm.fleetConfig = { defaults: { backend: "claude-code" }, instances: { "agent-1": { working_directory: home, backend: "claude-code", cli_adapter: "tmux", topic_id: 7, channel_id: "chat" } } } as any;
    const cli = { id: "codex", path: "C:\\codex.exe", runnable: true, readOnlySupport: true, supports: { execution: true, resume: true, mcp: true } };
    const machines = new Map([[b, { id: b, bootId: b, status: "online", platform: "win32", paneProtocol: 1, inventory: { clis: [cli] } }]]);
    const bridge = { probe: vi.fn(async () => ({ clis: [cli] })), prepareWorkspace: vi.fn(async (id: string, _allowed: () => boolean, machineId?: string) => `C:\\managed-${machineId || "local"}\\${id}`), hasActiveTask: () => false, get: () => null, start: () => { throw Error("No provider execution"); }, cancel: () => { throw Error("No cancellation"); } } as unknown as WindowsCliExecutor;
    any.runtimeWindowsExecutor = () => bridge; any.runtimeCoordinator = () => ({ machine: (id: string) => machines.get(id) });
    any.backendAvailabilityRows = () => [{ backend: "claude-code", state: "usable" }, { backend: "codex", state: "usable" }];
    const save = vi.fn(); any.saveFleetConfig = save; any.getUiStatus = () => ({ instances: Object.keys(fm.fleetConfig!.instances) });
    any.emitSseEvent = vi.fn();
    any.stopInstance = vi.fn(async (name: string) => { fm.lifecycle.invalidate(name); fm.lifecycle.daemons.delete(name); return { backgroundWorkEnded: false }; });
    writeFileSync(join(home, "windows-agents.json"), JSON.stringify({ version: 1, agents: [], requests: {} }));
    const service = fm.agentRuntimeChanges();
    await service.change("agent-1", { requestId: crypto.randomUUID(), expectedRevision: service.describe("agent-1").revision, runtime: "windows", machineId: b, backend: "codex", sandbox: "read-only", startNewConversation: true }, () => true);
    const config = fm.fleetConfig!.instances["agent-1"]!;
    expect(config).toMatchObject({ runtime: "windows", machine_id: b, backend: "codex" });
    expect(config).not.toHaveProperty("cli_adapter");
    expect(runtimeConfigProblem(config, "claude-code")).toBeNull();
    expect(save).toHaveBeenCalled();
    void a;
  });
});

describe("health and request context go through the adapter", () => {
  const runner = (status: "running" | "crashed" | "stopped") => ({ getProcessStatus: vi.fn(() => status), sendEscape: vi.fn(async () => {}), on() {} }) as unknown as InstanceRunner;
  const other = (r: InstanceRunner, process: "running" | "crashed" | "stopped"): CliAdapter => ({
    id: "other" as never, runner: r, capabilities: { ...tmuxCapabilities("codex"), paneView: false },
    start: async () => {}, stop: async () => {}, health: vi.fn(() => ({ process, lastEventAt: 1 })),
    sendPrompt: () => ({ accepted: true }), cancel: async () => {}, answerPermission: () => false,
    events: () => (async function* () {})(), sessionId: () => null,
  });
  it("a tmux instance's process state is the daemon's, read through TmuxAdapter.health", () => {
    const r = runner("crashed");
    const adapter = selectAdapter("codex", {}, { tmux: () => ({ runner: r as never, backend: { getSessionId: () => null } }) });
    const health = vi.spyOn(adapter, "health");
    expect(processStatusOf(r)).toBe("crashed");
    expect(health).toHaveBeenCalledTimes(1);
    expect((r as any).getProcessStatus).toHaveBeenCalledTimes(1);
  });
  it("the bound adapter answers, not the runner", () => {
    const r = runner("running");
    const adapter = other(r, "stopped");
    bindAdapter(adapter);
    expect(processStatusOf(r)).toBe("stopped");
    expect((r as any).getProcessStatus).not.toHaveBeenCalled();
  });
  it("a runner with no adapter bound answers itself (a daemon built before adapters, or a test double)", () => {
    const r = runner("running");
    expect(processStatusOf(r)).toBe("running");
  });
  it("the request-context code gets the tmux runner itself; another adapter's runner is refused", () => {
    const tmux = runner("running");
    selectAdapter("codex", {}, { tmux: () => ({ runner: tmux as never, backend: { getSessionId: () => null } }) });
    expect(requestContextTmuxRunner(tmux)).toBe(tmux);
    expect(requestContextTmuxRunner(undefined)).toBeUndefined();
    const unbound = runner("running");
    expect(requestContextTmuxRunner(unbound)).toBe(unbound);
    const foreign = runner("running");
    bindAdapter(other(foreign, "running"));
    expect(() => requestContextTmuxRunner(foreign)).toThrow(/Request context is not available/);
  });
  it("the fleet asks the adapter whether a recovered General runs (onDaemonReady), not the daemon", () => {
    const home = mkdtempSync(join(tmpdir(), "agend-adapter-health-"));
    const fm = new FleetManager(home);
    try {
      fm.fleetConfig = { defaults: {}, instances: { worker: { working_directory: home, general_topic: true } } } as any;
      const r = Object.assign(runner("running"), { bootId: "boot-1" });
      const adapter = other(r, "stopped");
      bindAdapter(adapter);
      fm.lifecycle.daemons.set("worker", r);
      const bindings = vi.spyOn(fm as any, "generalBindings");
      fm.onDaemonReady("worker", "boot-1");
      expect(adapter.health).toHaveBeenCalled();
      expect((r as any).getProcessStatus).not.toHaveBeenCalled();
      // The adapter said "stopped", so the selected start receipt is not settled.
      expect(bindings).not.toHaveBeenCalled();
    } finally {
      fm.stormWindow.shutdown(); fm.spawnGate.shutdown(); rmSync(home, { recursive: true, force: true });
    }
  });
  it("TmuxAdapter is what selectAdapter builds", () => {
    const r = runner("running");
    expect(selectAdapter("claude-code", { cli_adapter: "tmux" }, { tmux: () => ({ runner: r as never, backend: { getSessionId: () => null } }) })).toBeInstanceOf(TmuxAdapter);
  });
});
