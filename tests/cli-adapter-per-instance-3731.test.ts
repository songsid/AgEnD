/**
 * #3731, two follow-ups from the adapter seam's review, needed before any adapter other than `tmux` can be configured:
 *  1. A `cli_adapter` this build does not have refuses only the instance it applies to (`next` here: a name no build has, standing for a
 *     value written by a newer AgEnD before a rollback). The fleet loads, every other instance starts,
 *     and that one stays stopped with an error naming the field and the value. The validator still reports it.
 *  2. Request-context code that loops over every instance skips a runner another adapter built instead of throwing on it; only a call
 *     aimed at that one instance gets the refusal.
 */
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const fake = vi.hoisted(() => ({ created: [] as any[] }));

vi.mock("../src/backend-availability.js", async importOriginal => ({
  ...await importOriginal<typeof import("../src/backend-availability.js")>(),
  resolveBackendBinary: vi.fn(async () => "/fixture/claude"),
}));

vi.mock("../src/daemon.js", async importOriginal => {
  const original = await importOriginal<typeof import("../src/daemon.js")>();
  const { EventEmitter: Emitter } = await import("node:events");
  class FakeDaemon extends Emitter {
    static seq = 0;
    readonly bootId = `boot-${++FakeDaemon.seq}`;
    isPaused = false;
    constructor(public name: string) { super(); fake.created.push(this); }
    setDeliveryOutboxPort() {}
    setAgentCredentialIssuer() {}
    setPeerWorkingDirectories() {}
    setDecisionTeams() {}
    setDecisionSource() {}
    setStatusEmojiAvoidList() {}
    setWorkLeaseCheck() {}
    seedActivityNow() {}
    requestPauseWhenIdle() {}
    async start() {}
    async abortStartup() {}
    async stop() {}
    async sendEscape() {}
    getProcessStatus() { return "running"; }
    get lastPausedAt() { return null; }
  }
  return { ...original, Daemon: FakeDaemon };
});

import { FleetManager } from "../src/fleet-manager.js";
import { bindAdapter, requestContextTmuxRunner, requestContextTmuxRunnerOrSkip } from "../src/adapters/registry.js";
import { UnsupportedAdapterError, adapterRefusal, selectAdapter } from "../src/adapters/select.js";
import { tmuxCapabilities } from "../src/adapters/tmux-adapter.js";
import type { CliAdapter, InstanceRunner } from "../src/adapters/types.js";
import { UnsupportedCliError } from "../src/backend/types.js";
import { validateFleetConfig } from "../src/config-validator.js";
import { loadFleetConfigSource } from "../src/config.js";
import { captureRequestContextHelpers } from "../src/request-context-helper-readiness.js";

const fleets: FleetManager[] = [];
const dirs: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  fake.created.length = 0;
  for (const fm of fleets.splice(0)) { fm.stormWindow.shutdown(); fm.spawnGate.shutdown(); }
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function fleet(instances: Record<string, Record<string, unknown>>, defaults: Record<string, unknown> = {}) {
  const dataDir = join(tmpdir(), `agend-3731-pi-${process.pid}-${Date.now()}-${dirs.length}`);
  mkdirSync(dataDir, { recursive: true });
  dirs.push(dataDir);
  const fm = new FleetManager(dataDir);
  fleets.push(fm);
  const configs = Object.fromEntries(Object.entries(instances).map(([name, c]) => [name, { working_directory: join(dataDir, name), backend: "claude-code", ...c }]));
  fm.fleetConfig = { defaults, instances: configs } as any;
  vi.spyOn(fm as any, "connectIpcToInstance").mockResolvedValue(undefined);
  return { fm, configs };
}

const YAML = [
  "instances:",
  "  worker:",
  "    working_directory: /tmp/worker",
  "  newer:",
  "    working_directory: /tmp/newer",
  "    backend: grok",
  "    cli_adapter: next",
  "",
].join("\n");

describe("an unsupported cli_adapter refuses that instance, not the fleet", () => {
  it("the fleet loads: the instance keeps the value as written, and the others are untouched", () => {
    const config = loadFleetConfigSource(YAML);
    expect(Object.keys(config.instances).sort()).toEqual(["newer", "worker"]);
    expect(config.instances.newer.cli_adapter).toBe("next");
    expect(config.instances.worker.cli_adapter).toBeUndefined();
    // Under defaults too: it loads, and each instance that inherits it is the one refused (below).
    expect(loadFleetConfigSource("defaults:\n  cli_adapter: nonsense\ninstances:\n  a:\n    working_directory: /tmp/a\n").instances.a.cli_adapter).toBe("nonsense");
  });

  it("the validator still reports it, with the field", () => {
    const result = validateFleetConfig({ instances: { worker: { working_directory: "/tmp/worker" }, newer: { working_directory: "/tmp/newer", backend: "grok", cli_adapter: "next" } } });
    expect(result.errors).toEqual([expect.objectContaining({ path: "instances.newer.cli_adapter", message: expect.stringContaining('"next" is not supported yet') })]);
  });

  it("the refusal names the field and the value, and is an UnsupportedCliError (so an unattended start is not retried)", () => {
    const refusal = adapterRefusal("newer", "grok", { cli_adapter: "next" });
    expect(refusal).toBeInstanceOf(UnsupportedAdapterError);
    expect(refusal).toBeInstanceOf(UnsupportedCliError);
    expect(refusal!.message).toMatch(/^instances\.newer\.cli_adapter: "next" is not supported yet \(use "tmux"/);
    expect([adapterRefusal("worker", "claude-code", {}), adapterRefusal("worker", "claude-code", { cli_adapter: "tmux" })]).toEqual([null, null]);
  });

  it("a start of that instance is refused before anything is built for it; another instance starts", async () => {
    const { fm, configs } = fleet({ worker: {}, newer: { backend: "grok", cli_adapter: "next" } });
    await expect(fm.startInstance("newer", configs.newer as any, false)).rejects.toThrow(UnsupportedAdapterError);
    await expect(fm.startInstance("newer", configs.newer as any, false)).rejects.toThrow(/instances\.newer\.cli_adapter: "next" is not supported yet/);
    expect(fake.created).toHaveLength(0);
    await fm.startInstance("worker", configs.worker as any, false);
    expect(fake.created.map(d => d.name)).toEqual(["worker"]);
    expect(fm.lifecycle.daemons.has("worker")).toBe(true);
    expect(fm.lifecycle.daemons.has("newer")).toBe(false);
  });

  it("at fleet start: the others start, that one stays stopped, is not retried, and the reason is logged and posted", async () => {
    const { fm, configs } = fleet({ worker: {}, helper: {}, newer: { backend: "grok", cli_adapter: "next" } });
    const retry = vi.spyOn(fm, "scheduleStartupRetry");
    const notice = vi.spyOn(fm as any, "queueUnsupportedCliNotice");
    const logged = vi.spyOn((fm as any).logger, "error");
    await (fm as any).startInstancesWithConcurrency(Object.entries(configs), false);
    expect(fake.created.map(d => d.name).sort()).toEqual(["helper", "worker"]);
    expect(fm.lifecycle.daemons.has("newer")).toBe(false);
    expect(retry).not.toHaveBeenCalled();
    expect(notice).toHaveBeenCalledWith("newer", expect.stringMatching(/^instances\.newer\.cli_adapter: "next" is not supported yet \(use "tmux"/));
    expect(logged).toHaveBeenCalledWith(expect.objectContaining({ name: "newer" }), "Not starting instance: its cli_adapter is not available in this build");
  });

  it("an unsupported value under defaults refuses each instance that inherits it; one that sets tmux itself starts", async () => {
    const { fm, configs } = fleet({ own: { cli_adapter: "tmux" }, inherits: { cli_adapter: "nonsense" } }, { cli_adapter: "nonsense" });
    await (fm as any).startInstancesWithConcurrency(Object.entries(configs), false);
    expect(fake.created.map(d => d.name)).toEqual(["own"]);
  });

  it("a start that reaches the adapter selection without asking first is refused there the same way (the backstop)", async () => {
    const { fm, configs } = fleet({ worker: {} });
    await expect(fm.lifecycle.start("worker", { ...configs.worker, cli_adapter: "next" } as any, false)).rejects.toThrow(UnsupportedAdapterError);
    expect(() => selectAdapter("claude-code", { cli_adapter: "next" }, { tmux: () => { throw new Error("not built"); } })).toThrow(UnsupportedAdapterError);
    expect(fake.created).toHaveLength(0);
  });

  it("a fleet that leaves cli_adapter unset, or sets tmux, starts every instance exactly as before", async () => {
    const { fm, configs } = fleet({ a: {}, b: { cli_adapter: "tmux" } }, {});
    const retry = vi.spyOn(fm, "scheduleStartupRetry");
    await (fm as any).startInstancesWithConcurrency(Object.entries(configs), false);
    expect(fake.created.map(d => d.name).sort()).toEqual(["a", "b"]);
    expect(retry).not.toHaveBeenCalled();
  });
});

// ── 2. request context and a runner another adapter built ──

const runner = () => ({ getProcessStatus: vi.fn(() => "running"), sendEscape: vi.fn(async () => {}), on() {}, requestContextHelperReadiness: () => ({ version: 1, ready: true, generation: "g" }) }) as unknown as InstanceRunner;
const other = (r: InstanceRunner): CliAdapter => ({
  id: "other" as never, runner: r, capabilities: { ...tmuxCapabilities("codex"), paneView: false },
  start: async () => {}, stop: async () => {}, health: () => ({ process: "running", lastEventAt: 1 }),
  sendPrompt: () => ({ accepted: true }), cancel: async () => {}, answerPermission: () => false,
  events: () => (async function* () {})(), sessionId: () => null,
});
const tmuxRunner = () => { const r = runner(); selectAdapter("codex", {}, { tmux: () => ({ runner: r as never, backend: { getSessionId: () => null } }) }); return r; };
const foreignRunner = () => { const r = runner(); bindAdapter(other(r)); return r; };

describe("request-context loops skip a runner another adapter built", () => {
  it("in a loop the tmux runner is itself and another adapter's runner is skipped; a call aimed at it is still refused", () => {
    const tmux = tmuxRunner(), unbound = runner(), foreign = foreignRunner();
    expect([requestContextTmuxRunnerOrSkip(tmux), requestContextTmuxRunnerOrSkip(unbound), requestContextTmuxRunnerOrSkip(undefined)]).toEqual([tmux, unbound, undefined]);
    expect(() => requestContextTmuxRunnerOrSkip(foreign)).not.toThrow();
    expect(requestContextTmuxRunnerOrSkip(foreign)).toBeUndefined();
    expect(() => requestContextTmuxRunner(foreign)).toThrow(/Request context is not available for an instance that runs over other/);
  });

  it("the owners' readiness is judged over the tmux runners: another adapter's runner neither throws nor makes the fleet unready", () => {
    const { fm } = fleet({ worker: {}, other: {} });
    const any = fm as any;
    any.requestContextFactoryOwner = { current: () => true, bound: () => true };
    any.deliveryOutbox = { requestContextWork: { read: () => ({ incarnation: "gen" }) } };
    any.classicChannels = { getAll: () => [] };
    vi.spyOn(any, "contactGeneration").mockReturnValue("gen");
    fm.lifecycle.daemons.set("worker", tmuxRunner() as never);
    expect(any.requestContextOwnersReady()).toBe(true);
    fm.lifecycle.daemons.set("other", foreignRunner() as never);
    expect(any.requestContextOwnersReady()).toBe(true);
    // A tmux runner that is not ready still makes it unready: the skip is for other adapters only.
    fm.lifecycle.daemons.set("worker", Object.assign(tmuxRunner(), { requestContextHelperReadiness: () => ({ version: 1, ready: false }) }) as never);
    expect(any.requestContextOwnersReady()).toBe(false);
  });

  it("an owner whose name now runs on another adapter is an unready helper, not an exception", () => {
    const tmux = tmuxRunner(), foreign = foreignRunner();
    const owners = [{ name: "worker", daemon: tmux as never, prepared: { bound: () => true } }];
    const helpers = captureRequestContextHelpers(owners, () => requestContextTmuxRunnerOrSkip(foreign) as never);
    expect([helpers.ready, helpers.unready]).toEqual([false, ["worker"]]);
    expect(captureRequestContextHelpers(owners, () => requestContextTmuxRunnerOrSkip(tmux) as never).ready).toBe(true);
  });

  it("every call in the fleet is pinned: the loops over all instances skip, and only calls aimed at one instance may refuse", () => {
    const source = readFileSync(join(import.meta.dirname, "..", "src", "fleet-manager.ts"), "utf8");
    const lines = (needle: RegExp) => source.split("\n").filter(l => needle.test(l)).map(l => l.trim());
    // Loops over every instance (or every request-context owner): helper readiness at activation, the busy list, owners' readiness, a root's stop.
    expect(lines(/requestContextTmuxRunnerOrSkip\(/).length).toBe(4);
    expect(lines(/captureRequestContextHelpers\(candidates,name=>requestContextTmuxRunnerOrSkip\(/)).toHaveLength(1);
    expect(lines(/const tmux=requestContextTmuxRunnerOrSkip\(daemon\);if\(tmux\)held\.set/)).toHaveLength(1);
    expect(lines(/for\(const \[name,runner\]of this\.daemons\)\{const daemon=requestContextTmuxRunnerOrSkip\(runner\);if\(!daemon\)continue;/)).toHaveLength(1);
    expect(lines(/for\(const \[name,runner\]of \[\.\.\.this\.daemons\]\)\{const daemon=requestContextTmuxRunnerOrSkip\(runner\);if\(!daemon\)continue;/)).toHaveLength(1);
    // Aimed at one instance: the Hub input to the agent asked, and the instance this start just published.
    expect(lines(/requestContextTmuxRunner\((?!OrSkip)/).filter(l => !l.startsWith("import "))).toEqual([
      "const daemon = requestContextTmuxRunner(this.daemons.get(input.agent));",
      expect.stringContaining("this.requestContextOwnerStarted(name,requestContextTmuxRunner(owned))"),
    ]);
  });
});
