/**
 * S-341 "Only AgEnD connectors" (docs/design/agend-connector.md §4.1, C23, C24; all or nothing, leader 2026-12-08).
 * Fake `codex` / `muse` binaries stand in for the CLIs' own server lists (their real output shapes, as read from codex
 * 0.169 and muse 1.4.25); the backends, the daemon's status record and the create paths are the real code. No CLI,
 * account, pane or network.
 */
import * as fleetManagerModule from "../src/fleet-manager.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import yaml from "js-yaml";
import {
  CONNECTORS_ONLY_STATUS_FILE, codexListedServers, codexServerKey, connectorsOnlyStatus, museListedServers, readConnectorsOnlyStatus,
} from "../src/agend-connectors-only.js";
import { ClaudeCodeBackend, claudeManagedMcpPath, claudeOwnMcpServerNames } from "../src/backend/claude-code.js";
import { CodexBackend } from "../src/backend/codex.js";
import { MuseBackend } from "../src/backend/muse.js";
import { kiroAgentPath, kiroOwnMcpServerNames, writeKiroAgent, type KiroAgentSpec } from "../src/backend/kiro-agent.js";
import type { CliBackendConfig } from "../src/backend/types.js";
import { autoGeneralInstanceConfig, NEW_INSTANCE_CONNECTORS_ONLY } from "../src/config.js";
import { connectorConfigProblems } from "../src/connector-registry.js";
import { draftWebOnly } from "../src/quickstart-api.js";
import { newQuickstartFleet } from "../src/quickstart.js";
import { platformGeneralPlan } from "../src/platform-general.js";
import { buildFleetConfig, type WizardAnswers } from "../src/setup-wizard.js";
import type { FleetConfig } from "../src/types.js";
import { TmuxManager } from "../src/tmux-manager.js";

vi.mock("../src/logger.js", async original => {
  const silent: Record<string, unknown> = new Proxy({}, { get: (_t, key) => (key === "child" ? () => silent : key === "level" ? "silent" : () => {}) });
  return { ...await original<typeof import("../src/logger.js")>(), createLogger: () => silent };
});

let root: string;
const savedHome = process.env.AGEND_HOME, savedXdg = process.env.XDG_CONFIG_HOME;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), "agend-s341-")); process.env.AGEND_HOME = root; });
afterEach(() => {
  vi.restoreAllMocks();
  if (savedHome === undefined) delete process.env.AGEND_HOME; else process.env.AGEND_HOME = savedHome;
  if (savedXdg === undefined) delete process.env.XDG_CONFIG_HOME; else process.env.XDG_CONFIG_HOME = savedXdg;
  rmSync(root, { recursive: true, force: true });
});

const AGEND = { agend: { command: "node", args: ["mcp-server.js"], env: {} } };
const config = (over: Partial<CliBackendConfig> = {}): CliBackendConfig =>
  ({ workingDirectory: join(root, "work"), instanceDir: join(root, "inst"), instanceName: "alpha", mcpServers: AGEND, onlyAgendConnectors: true, ...over });

/**
 * A stand-in CLI: prints the server list from SERVERS_FILE, applying `-c mcp_servers.<name>.enabled=false` overrides
 * except for names in FORCED (a layer AgEnD cannot switch off). FAIL=1: exits 1. Its arguments go to ARGS_FILE.
 */
function fakeCli(kind: "codex" | "muse", servers: Array<{ name: string; source?: string }>, opts: { forced?: string[]; fail?: boolean } = {}) {
  const dir = mkdtempSync(join(root, `fake-${kind}-`)), bin = join(dir, `fake-${kind}`), args = join(dir, "args.json");
  writeFileSync(join(dir, "servers.json"), JSON.stringify(servers));
  writeFileSync(bin, `#!${process.execPath}
const { readFileSync, appendFileSync } = require("node:fs");
appendFileSync(${JSON.stringify(args)}, JSON.stringify({ argv: process.argv.slice(2), cwd: process.cwd() }) + "\\n");
if (${opts.fail ? "true" : "false"}) { process.stderr.write("boom"); process.exit(1); }
const forced = new Set(${JSON.stringify(opts.forced ?? [])});
const argv = process.argv.slice(2), off = new Set();
for (let i = 0; i < argv.length; i++) if (argv[i] === "-c") { const m = /^mcp_servers\\.(?:"([^"]+)"|([A-Za-z0-9_-]+))\\.enabled=false$/.exec(argv[i + 1] || ""); if (m) off.add(m[1] || m[2]); }
const servers = JSON.parse(readFileSync(${JSON.stringify(join(dir, "servers.json"))}, "utf8"));
const enabled = (s) => !off.has(s.name) || forced.has(s.name);
process.stderr.write("WARNING: proceeding\\n");
if (${JSON.stringify(kind)} === "codex") process.stdout.write(JSON.stringify(servers.map(s => ({ name: s.name, enabled: enabled(s), disabled_reason: null }))));
else process.stdout.write(JSON.stringify({ servers: servers.map(s => ({ name: s.name, enabled: enabled(s), source: s.source || "user" })) }));
`);
  chmodSync(bin, 0o755);
  const calls = () => existsSync(args) ? readFileSync(args, "utf8").trim().split("\n").map(l => JSON.parse(l) as { argv: string[]; cwd: string }) : [];
  return { bin, calls };
}

describe("the status record: plain reasons, kept for Settings", () => {
  it("says what each state means, and names what still loads and what was left out", () => {
    expect(connectorsOnlyStatus("codex", "active", { leftOut: ["wiki", "git"] }).reason).toBe("Only AgEnD connectors: checked at this launch. Left out at this launch: git, wiki.");
    expect(connectorsOnlyStatus("muse", "partly", { stillLoads: ["fs"], detail: "from this folder's .mcp.json" }).reason).toBe("Partly: fs still loads (from this folder's .mcp.json).");
    expect(connectorsOnlyStatus("muse", "partly", { stillLoads: ["b", "a"] }).reason).toBe("Partly: a, b still load.");
    expect(connectorsOnlyStatus("codex", "not-verified").reason).toBe("Not verified: AgEnD could not read this AI tool's server list at this launch.");
    expect(connectorsOnlyStatus("claude-code", "not-applied", { detail: "x." }).reason).toBe("Not applied: x.");
    expect(connectorsOnlyStatus("grok", "unsupported").reason).toBe("Not applied: this AI tool loads its own MCP servers too.");
  });
  it("parses the CLIs' list output (a warning before it included); anything else is unreadable", () => {
    expect(codexListedServers('WARNING: x\n[{"name":"agend","enabled":true},{"name":"p","enabled":false}]')).toEqual({ enabled: ["agend"], disabled: ["p"] });
    expect(codexListedServers("nope")).toBeNull();
    expect(codexListedServers('[{"enabled":true}]')).toBeNull();
    expect(museListedServers('{"servers":[{"name":"agend","enabled":true,"source":"user"},{"name":"x","enabled":false}]}')).toEqual({ enabled: [{ name: "agend", source: "user" }] });
    expect(museListedServers('{"other":1}')).toBeNull();
    expect(codexServerKey("my-server_1")).toBe("mcp_servers.my-server_1");
    expect(codexServerKey("odd.name")).toBe('mcp_servers."odd.name"');
  });
});

describe("Codex: Codex's own list, every other server switched off, and checked again", () => {
  function codex(fake: ReturnType<typeof fakeCli>) {
    const backend = new CodexBackend(join(root, "inst"));
    (backend as unknown as { binaryPath: string }).binaryPath = fake.bin;
    return backend;
  }
  it("switches off every other server Codex would load, from any layer, and proves it", async () => {
    const fake = fakeCli("codex", [{ name: "agend-alpha" }, { name: "wiki" }, { name: "projserver" }]);
    const backend = codex(fake);
    mkdirSync(join(root, "work"), { recursive: true });
    const status = await backend.checkOnlyAgendConnectors(config(), join(root, "work"));
    expect(status).toMatchObject({ state: "active", left_out: ["projserver", "wiki"], still_loads: [] });
    expect(fake.calls().map(c => c.argv)).toEqual([
      ["mcp", "list", "--json"],
      ["mcp", "list", "--json", "-c", "mcp_servers.wiki.enabled=false", "-c", "mcp_servers.projserver.enabled=false"],
    ]);
    expect(fake.calls()[0]!.cwd).toBe(join(root, "work"));
    const cmd = backend.buildCommand(config({ skipResume: true }));
    expect(cmd).toContain(" -c 'mcp_servers.wiki.enabled=false' -c 'mcp_servers.projserver.enabled=false'");
    // Switched off for this agent: no overrides, whatever the last check found.
    expect(backend.buildCommand(config({ skipResume: true, onlyAgendConnectors: false }))).not.toContain("enabled=false");
  });
  it("only AgEnD's: active at once, one list call", async () => {
    const fake = fakeCli("codex", [{ name: "agend-alpha" }]);
    expect(await codex(fake).checkOnlyAgendConnectors(config(), root)).toMatchObject({ state: "active", left_out: [] });
    expect(fake.calls()).toHaveLength(1);
  });
  it("a server a layer keeps on is named (partly); an unreadable list is not verified", async () => {
    const forced = fakeCli("codex", [{ name: "agend-alpha" }, { name: "wiki" }, { name: "managed" }], { forced: ["managed"] });
    expect(await codex(forced).checkOnlyAgendConnectors(config(), root)).toMatchObject({ state: "partly", still_loads: ["managed"], left_out: ["wiki"],
      reason: "Partly: managed still loads (added by a Codex layer AgEnD cannot switch off). Left out at this launch: wiki." });
    const failing = fakeCli("codex", [], { fail: true });
    const backend = codex(failing);
    expect(await backend.checkOnlyAgendConnectors(config(), root)).toMatchObject({ state: "not-verified" });
    expect(backend.buildCommand(config({ skipResume: true }))).not.toContain("enabled=false");
  });
});

describe("Muse: none of the person's servers in its settings, and Muse's own list checked", () => {
  function muse(fake: ReturnType<typeof fakeCli>, shared: Record<string, unknown>) {
    process.env.XDG_CONFIG_HOME = join(root, "xdg");
    mkdirSync(join(root, "xdg", "muse"), { recursive: true });
    writeFileSync(join(root, "xdg", "muse", "settings.json"), JSON.stringify({ schema_version: 1, mcpServers: shared }));
    const backend = new MuseBackend(join(root, "inst"));
    mkdirSync(join(root, "inst"), { recursive: true });
    (backend as unknown as { binaryPath: string }).binaryPath = fake.bin;
    return backend;
  }
  const written = () => JSON.parse(readFileSync(join(root, "inst", "muse-xdg", "muse", "settings.json"), "utf8")).mcpServers;
  it("leaves the person's servers out and is active when Muse lists only AgEnD's", async () => {
    const backend = muse(fakeCli("muse", [{ name: "agend-agend-alpha" }]), { wiki: { command: "w" }, git: { command: "g" } });
    backend.writeConfig(config());
    expect(Object.keys(written())).toEqual(["agend-agend-alpha"]);
    expect(await backend.checkOnlyAgendConnectors(config(), root)).toMatchObject({ state: "active", left_out: ["git", "wiki"] });
  });
  it("names what a trusted folder still adds (partly); the switch off keeps the person's servers", async () => {
    const backend = muse(fakeCli("muse", [{ name: "agend-agend-alpha" }, { name: "fs", source: "project" }]), { wiki: { command: "w" } });
    backend.writeConfig(config());
    const status = await backend.checkOnlyAgendConnectors(config(), root);
    expect(status).toMatchObject({ state: "partly", still_loads: ["fs"], left_out: ["wiki"] });
    expect(status.reason).toBe("Partly: fs still loads (from this folder's .mcp.json). Left out at this launch: wiki.");
    backend.writeConfig(config({ onlyAgendConnectors: false }));
    expect(Object.keys(written()).sort()).toEqual(["agend-agend-alpha", "wiki"]);
  });
  it("an unreadable list is not verified", async () => {
    const backend = muse(fakeCli("muse", [], { fail: true }), {});
    backend.writeConfig(config());
    expect(await backend.checkOnlyAgendConnectors(config(), root)).toMatchObject({ state: "not-verified" });
  });
});

describe("Claude Code: --strict-mcp-config, except under a managed-mcp.json", () => {
  const savedConfigDir = process.env.CLAUDE_CONFIG_DIR;
  beforeEach(() => { process.env.CLAUDE_CONFIG_DIR = join(root, "claude-config"); });
  afterEach(() => { if (savedConfigDir === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = savedConfigDir; });
  const claude = (managed: string | null) => { const b = new ClaudeCodeBackend(join(root, "inst")); b.managedMcpPath = managed; return b; };
  const cfg = (over: Partial<CliBackendConfig> = {}) => config({ workingDirectory: join(root, "work"), ...over });

  it("adds the flag after the check, names the person's servers it leaves out, and not when the switch is off", async () => {
    mkdirSync(join(root, "work"), { recursive: true });
    mkdirSync(join(root, "claude-config"), { recursive: true });
    writeFileSync(join(root, "claude-config", ".claude.json"), JSON.stringify({ mcpServers: { wiki: {}, agend: {} }, projects: { [join(root, "work")]: { mcpServers: { local: {} } } } }));
    writeFileSync(join(root, "work", ".mcp.json"), JSON.stringify({ mcpServers: { git: {} } }));
    const b = claude(join(root, "no-managed.json"));
    expect(b.buildCommand(cfg())).not.toContain("--strict-mcp-config");   // not checked yet: nothing promised
    expect(await b.checkOnlyAgendConnectors(cfg(), join(root, "work"))).toMatchObject({ state: "active", left_out: ["git", "local", "wiki"] });
    expect(b.buildCommand(cfg()).match(/--strict-mcp-config/g)).toHaveLength(1);
    expect(b.buildCommand(cfg({ onlyAgendConnectors: false }))).not.toContain("--strict-mcp-config");
  });
  it("a managed launch passes the same argument", async () => {
    const b = claude(null);
    await b.checkOnlyAgendConnectors(cfg(), root);
    let seen: string[] = [];
    const binding = { home: join(root, "h"), profile: "spare", id: "c1", revision: 1, kind: "api-key" };
    (b as any).managedLaunch = { binding, command: (args: string[]) => { seen = args; return "managed"; } };
    expect(b.buildCommand(cfg({ managedClaudeCredential: binding as any, backendOptions: { credential_profile: "spare" } }))).toBe("managed");
    expect(seen).toContain("--strict-mcp-config");
  });
  it("under a managed-mcp.json it is not applied (Claude Code would not start), and says why", async () => {
    writeFileSync(join(root, "managed-mcp.json"), "{}");
    const b = claude(join(root, "managed-mcp.json"));
    expect(await b.checkOnlyAgendConnectors(cfg(), root)).toMatchObject({ state: "not-applied", code: "managed_mcp",
      reason: "Not applied: the AgEnD computer has a managed MCP setup (managed-mcp.json), and under it Claude Code can't start with only AgEnD's servers." });
    expect(b.buildCommand(cfg())).not.toContain("--strict-mcp-config");
    expect(claudeManagedMcpPath("linux")).toBe("/etc/claude-code/managed-mcp.json");
    expect(claudeManagedMcpPath("darwin")).toBe("/Library/Application Support/ClaudeCode/managed-mcp.json");
    expect(claudeManagedMcpPath("win32")).toBe("C:\\Program Files\\ClaudeCode\\managed-mcp.json");
    expect(claudeOwnMcpServerNames(join(root, "missing.json"), join(root, "missing"))).toEqual([]);
  });
});

describe("Kiro: the agent file leaves mcp.json out; a launch on the shared file is not applied", () => {
  const spec = (over: Partial<KiroAgentSpec> = {}): KiroAgentSpec => ({ workingDirectory: join(root, "work"), instance: "alpha", fleet: "f", instanceDir: join(root, "inst"), serverNames: ["agend"], ...over });
  it("writes includeMcpJson false only with the switch, and names the mcp.json servers it leaves out", () => {
    writeKiroAgent(spec({ includeMcpJson: false }), undefined);
    expect(JSON.parse(readFileSync(kiroAgentPath(spec()), "utf8")).includeMcpJson).toBe(false);
    writeKiroAgent(spec(), undefined);
    expect(JSON.parse(readFileSync(kiroAgentPath(spec()), "utf8")).includeMcpJson).toBe(true);
    mkdirSync(join(root, "home", ".kiro", "settings"), { recursive: true });
    mkdirSync(join(root, "work", ".kiro", "settings"), { recursive: true });
    writeFileSync(join(root, "home", ".kiro", "settings", "mcp.json"), JSON.stringify({ mcpServers: { wiki: {} } }));
    writeFileSync(join(root, "work", ".kiro", "settings", "mcp.json"), JSON.stringify({ mcpServers: { fs: {}, "agend-alpha": {} } }));
    expect(kiroOwnMcpServerNames(join(root, "work"), join(root, "home"))).toEqual(["fs", "wiki"]);
  });
  it("the backend: active as its own agent, not applied in a legacy or shared launch", async () => {
    const { KiroBackend } = await import("../src/backend/kiro.js");
    const b = new KiroBackend(join(root, "inst"), { version: "kiro-cli 3.3.0", supportsLegacyUi: true, supportsTui: true, supportsV3: true, agentEngines: ["v2", "v1", "v3"], supportsEffortFlag: true, source: "version" } as any) as any;
    mkdirSync(join(root, "work"), { recursive: true });
    const cfg = config({ workingDirectory: join(root, "work") });
    writeKiroAgent(b.agentSpec(cfg), undefined);
    b.connectorsOnlyMode = "agent";
    expect(await b.checkOnlyAgendConnectors(cfg, join(root, "work"))).toMatchObject({ state: "active" });
    b.connectorsOnlyMode = "legacy";
    expect(await b.checkOnlyAgendConnectors(cfg, join(root, "work"))).toMatchObject({ state: "not-applied", code: "kiro_shared" });
    b.connectorsOnlyMode = "shared";
    expect((await b.checkOnlyAgendConnectors(cfg, join(root, "work"))).code).toBe("kiro_resume");
    expect((await b.checkOnlyAgendConnectors(cfg, join(root, "work"))).reason).toMatch(/^Not applied: this resumed conversation keeps its saved Kiro agent, which uses the shared MCP file\. It applies when the conversation runs as this agent\.$/);
    // An agent file written without the switch is never reported active.
    b.connectorsOnlyMode = "agent";
    writeKiroAgent(b.agentSpec(config({ workingDirectory: join(root, "work"), onlyAgendConnectors: false })), undefined);
    expect(await b.checkOnlyAgendConnectors(cfg, join(root, "work"))).toMatchObject({ state: "not-verified" });
  });
});

describe("the daemon: checked at each launch, recorded for Settings, never a failed launch", () => {
  async function daemon(backend: Record<string, unknown>, instance: Record<string, unknown> = { only_agend_connectors: true }) {
    const { Daemon } = await import("../src/daemon.js");
    const dir = join(root, "instances", "rep");
    mkdirSync(dir, { recursive: true });
    const logger: any = { info() {}, warn() {}, error() {}, debug() {}, child() { return logger; } };
    const d: any = new Daemon("rep", { working_directory: root, backend: "codex", log_level: "silent",
      restart_policy: { max_retries: 0, backoff: "linear", reset_after: 0 }, context_guardian: { grace_period_ms: 600_000, max_age_hours: 0 }, ...instance } as any,
      dir, false, backend as any, {} as any, logger);
    const notes: unknown[] = [];
    d.on("backend_launch_warning", (e: unknown) => notes.push(e));
    return { d, dir, notes };
  }
  it("writes the backend's status; anything short of active also goes to the Log; off removes it", async () => {
    const { d, dir, notes } = await daemon({ checkOnlyAgendConnectors: async () => connectorsOnlyStatus("codex", "partly", { stillLoads: ["x"] }) });
    await d.checkOnlyAgendConnectors(config(), root);
    expect(readConnectorsOnlyStatus(dir)).toMatchObject({ state: "partly", still_loads: ["x"] });
    expect(notes).toEqual([{ name: "rep", message: "Partly: x still loads.", quiet: true }]);
    await d.checkOnlyAgendConnectors(config({ onlyAgendConnectors: false }), root);
    expect(existsSync(join(dir, CONNECTORS_ONLY_STATUS_FILE))).toBe(false);
  });
  it("a backend without the check is unsupported; a check that throws is not verified", async () => {
    const plain = await daemon({});
    await plain.d.checkOnlyAgendConnectors(config(), root);
    expect(readConnectorsOnlyStatus(plain.dir)).toMatchObject({ state: "unsupported", reason: "Not applied: this AI tool loads its own MCP servers too." });
    const throwing = await daemon({ checkOnlyAgendConnectors: async () => { throw new Error("x"); } });
    await throwing.d.checkOnlyAgendConnectors(config(), root);
    expect(readConnectorsOnlyStatus(throwing.dir)).toMatchObject({ state: "not-verified" });
  });
  it("the launch config carries it only when set, and never for a restricted Classic room", async () => {
    const on = await daemon({});
    expect(on.d.buildBackendConfig(true).onlyAgendConnectors).toBe(true);
    const off = await daemon({}, {});
    expect(off.d.buildBackendConfig(true).onlyAgendConnectors).toBeUndefined();
    on.d.classicRestriction = { policyRevision: 1 };
    expect(on.d.buildBackendConfig(true).onlyAgendConnectors).toBeUndefined();
  });
});

describe("the launch waits for the check, and a pause or stop meanwhile cancels it (Fable F1)", () => {
  // The harness of claude-credential-spec-cleanup-4087: a real Daemon, a stub tmux and backend, no window ever made.
  async function launching() {
    const { Daemon } = await import("../src/daemon.js");
    const instanceDir = join(root, "instance");
    mkdirSync(instanceDir, { recursive: true });
    const logger: any = { debug() {}, info() {}, warn() {}, error() {}, child() { return logger; } };
    const d: any = new Daemon("worker", {
      working_directory: root, backend: "codex", only_agend_connectors: true,
      restart_policy: { max_retries: 5, backoff: "linear", reset_after: 0, health_check_interval_ms: 1_000 },
      context_guardian: { grace_period_ms: 600_000, max_age_hours: 0 },
      hang_detector: { enabled: false, timeout_minutes: 10, idle_debounce_ms: 10 }, log_level: "silent",
    } as any, instanceDir, false, { binaryName: "codex", getReadyPattern: () => /›/ } as any, undefined, logger);
    d.checkMcpServerAlive = () => {};
    d.setProcessStatus("running");
    vi.spyOn(TmuxManager, "sessionExists").mockResolvedValue(true);
    vi.spyOn(TmuxManager, "getServerPid").mockResolvedValue(4242);
    vi.spyOn(TmuxManager, "ensureSession").mockResolvedValue(undefined);
    const windows: string[] = [];
    d.tmux = {
      getWindowId: () => "@1",
      respawnWindow: vi.fn(async () => { windows.push("respawnWindow"); }),
      createWindow: vi.fn(async () => { windows.push("createWindow"); return "@2"; }),
      setRemainOnExit: vi.fn(async () => {}), pipeOutput: vi.fn(async () => {}),
    };
    d.bindInstanceStateOutputListener = () => { throw new Error("stop after spawn"); };
    let release!: () => void, entered!: () => void;
    const checked = new Promise<void>(r => { entered = r; });
    d.backend = {
      binaryName: "codex", buildCommand: vi.fn(() => "codex"), getReadyPattern: () => /›/, writeConfig: vi.fn(),
      checkOnlyAgendConnectors: vi.fn(async () => { entered(); await new Promise<void>(r => { release = r; }); return connectorsOnlyStatus("codex", "active"); }),
    };
    return { d, windows, checked, release: () => release(), instanceDir };
  }
  for (const wake of [true, false]) {
    it(`${wake ? "a wake" : "a crash respawn"}: stopped during the check, no window is made; undisturbed, it launches`, async () => {
      const stopped = await launching();
      const run = stopped.d.trySpawnInsideGate(wake);
      await stopped.checked;
      stopped.d.launchFenceEpoch++;
      stopped.release();
      await expect(run).rejects.toThrow(/Launch cancelled: the instance was stopped or paused/);
      expect(stopped.windows).toEqual([]);

      rmSync(stopped.instanceDir, { recursive: true, force: true });
      const plain = await launching();
      const ok = plain.d.trySpawnInsideGate(wake);
      await plain.checked;
      plain.release();
      await expect(ok).rejects.toThrow(/stop after spawn/);
      expect(plain.windows).toEqual([wake ? "respawnWindow" : "createWindow"]);
    });
  }
});

describe("C23: on for agents created from now on, off for existing ones", () => {
  it("every creation helper writes it; an existing entry is never touched", () => {
    expect(NEW_INSTANCE_CONNECTORS_ONLY).toEqual({ only_agend_connectors: true });
    expect(autoGeneralInstanceConfig({}, "/tmp/g", "tg").only_agend_connectors).toBe(true);
    expect(platformGeneralPlan({}, [{ type: "telegram", id: "tg" } as any], 0, root, {})?.instance.only_agend_connectors).toBe(true);
    const answers: WizardAnswers = { channelType: "telegram", backend: "codex", botTokenEnv: "T", groupId: -100, channelMode: "topic", accessMode: "locked",
      allowedUsers: [], projectRoots: [], instances: [], costGuard: { enabled: false }, dailySummary: { enabled: false } } as unknown as WizardAnswers;
    expect((buildFleetConfig(answers).defaults as Record<string, unknown>).only_agend_connectors).toBe(true);
    expect(newQuickstartFleet([], [], "codex").defaults.only_agend_connectors).toBe(true);
    const cfg = { defaults: {}, instances: { old: { working_directory: "/tmp/old" } } } as unknown as FleetConfig;
    const draft = draftWebOnly(cfg, { instance_name: "fresh", backend: "codex", working_directory: "/tmp/fresh" } as any);
    expect(draft.instances.fresh!.only_agend_connectors).toBe(true);
    expect(draft.instances.old).not.toHaveProperty("only_agend_connectors");
    const kept = draftWebOnly(cfg, { instance_name: "old", backend: "codex", working_directory: "/tmp/old" } as any);
    expect(kept.instances.old).not.toHaveProperty("only_agend_connectors");
  });
  it("create_instance writes it into fleet.yaml; the existing entry beside it stays off", async () => {
    const dataDir = mkdtempSync(join(root, "data-")), projectDir = mkdtempSync(join(root, "proj-")), configPath = join(dataDir, "fleet.yaml");
    writeFileSync(configPath, "channel:\n  type: telegram\n  mode: topic\n  bot_token_env: T\n  group_id: -100\n  access: { mode: locked, allowed_users: [1] }\ninstances:\n  old:\n    working_directory: /tmp/old\n");
    const { FleetManager } = fleetManagerModule;
    const { CreateInstanceArgs } = await import("../src/outbound-schemas.js");
    const fm = new FleetManager(dataDir);
    fm.loadConfig(configPath);
    vi.spyOn(fm, "createForumTopic").mockResolvedValue("902");
    vi.spyOn(fm.lifecycle, "start").mockResolvedValue(undefined);
    vi.spyOn(fm, "connectIpcToInstance").mockResolvedValue(undefined);
    let error: string | undefined;
    await fm.lifecycle.handleCreate(CreateInstanceArgs.parse({ directory: projectDir, topic_name: "k" }), (_v, m) => { error = m; });
    expect(error).toBeUndefined();
    const instances = (yaml.load(readFileSync(configPath, "utf-8")) as { instances: Record<string, Record<string, unknown>> }).instances;
    expect(instances["k-t902"]!.only_agend_connectors).toBe(true);
    expect(instances.old).not.toHaveProperty("only_agend_connectors");
    await new Promise(r => setTimeout(r, 300));
  });
  it("is validated as true or false", () => {
    expect(connectorConfigProblems({ instances: { a: { only_agend_connectors: "yes" } }, defaults: { only_agend_connectors: 1 } })).toEqual([
      { path: "defaults.only_agend_connectors", message: "must be true or false" },
      { path: "instances.a.only_agend_connectors", message: "must be true or false" },
    ]);
    expect(connectorConfigProblems({ instances: { a: { only_agend_connectors: false } } })).toEqual([]);
  });
});
