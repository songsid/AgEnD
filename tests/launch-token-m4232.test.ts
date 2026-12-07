vi.mock("node:child_process", async importOriginal => {
  const real = await importOriginal<typeof import("node:child_process")>();
  return { ...real, execFileSync: (file: string, args: string[], ...rest: any[]) => file.endsWith("agy")
    ? (args[0] === "--version" ? "agy 1.3.1" : "--effort (low|medium|high)") : (real.execFileSync as any)(file, args, ...rest),
    spawnSync: (file: string, args: string[], ...rest: any[]) => file.endsWith("agy")
      ? { status: 0, signal: null, stdout: "", stderr: "  --effort  Reasoning effort (low|medium|high)\n", pid: 0, output: [] }
      : (real.spawnSync as any)(file, args, ...rest) };
});
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AntigravityBackend } from "../src/backend/antigravity.js";
import { OpenCodeBackend, opencodeWrapperPath } from "../src/backend/opencode.js";
import type { CliBackendConfig } from "../src/backend/types.js";
import { LAUNCH_TOKEN_ENV, LAUNCH_TOKEN_FILE_ENV, takeLaunchToken, writeLaunchTokenFile } from "../src/channel/launch-token.js";
import { RequestContextHelperAdmission } from "../src/request-context-helper.js";

// M-4232: the per-launch connector token stays out of workspace files and out of the CLI's own environment.
const TOKEN = "ab".repeat(32);
let root: string;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), "agend-m4232-")); });
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("takeLaunchToken", () => {
  it("reads the token from the environment and removes both variables", () => {
    const env: NodeJS.ProcessEnv = { [LAUNCH_TOKEN_ENV]: TOKEN, [LAUNCH_TOKEN_FILE_ENV]: "/nowhere", OTHER: "x" };
    expect(takeLaunchToken(env)).toBe(TOKEN);
    expect(env).toEqual({ OTHER: "x" });
  });

  it("reads a private token file, which the Fleet's agy launch writes 0600", () => {
    const file = join(root, "agy-launch-token");
    writeLaunchTokenFile(file, TOKEN);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    const env: NodeJS.ProcessEnv = { [LAUNCH_TOKEN_FILE_ENV]: file };
    expect(takeLaunchToken(env)).toBe(TOKEN);
    expect(env).toEqual({});
  });

  it("refuses a symlink, an oversized file, a wrong shape and a missing file", () => {
    const real = join(root, "real"), link = join(root, "link"), big = join(root, "big"), bad = join(root, "bad");
    writeFileSync(real, TOKEN); symlinkSync(real, link);
    writeFileSync(big, TOKEN + " ".repeat(300)); writeFileSync(bad, "not-a-token");
    for (const file of [link, big, bad, join(root, "missing")]) expect(takeLaunchToken({ [LAUNCH_TOKEN_FILE_ENV]: file })).toBeUndefined();
    expect(() => writeLaunchTokenFile(join(root, "x"), "short")).toThrow();
  });

  it("a token read from the file is admitted by the Fleet's helper gate", () => {
    const gate = new RequestContextHelperAdmission(), token = gate.begin(); gate.confirm(token);
    const file = join(root, "agy-launch-token"); writeLaunchTokenFile(file, token);
    expect(gate.admit({ type: "mcp_ready", launchToken: takeLaunchToken({ [LAUNCH_TOKEN_FILE_ENV]: file }) }, {})).toBe(true);
  });
});

describe("OpenCode keeps the launch token out of opencode.json", () => {
  let instances: string, instanceDir: string, work: string;
  const config = (overrides: Partial<CliBackendConfig> = {}): CliBackendConfig => ({
    workingDirectory: work, instanceDir, instanceName: "oc-worker",
    mcpServers: { agend: { command: "node", args: ["/opt/agend/mcp-server.js"],
      env: { AGEND_SOCKET_PATH: join(instanceDir, "channel.sock"), [LAUNCH_TOKEN_ENV]: TOKEN } } },
    ...overrides,
  });
  beforeEach(() => {
    instances = join(root, "instances"); instanceDir = join(instances, "oc-worker"); work = join(root, "work");
    mkdirSync(instanceDir, { recursive: true }); mkdirSync(work, { recursive: true });
  });

  it("registers a private wrapper; the workspace file holds no token and no environment", () => {
    new OpenCodeBackend(instanceDir).writeConfig(config());
    const text = readFileSync(join(work, "opencode.json"), "utf-8");
    expect(text).not.toContain(TOKEN);
    expect(text).not.toContain(LAUNCH_TOKEN_ENV);
    const wrapper = opencodeWrapperPath(instanceDir, "agend");
    expect(JSON.parse(text).mcp["agend-oc-worker"]).toEqual({ type: "local", command: [wrapper] });
    expect(statSync(wrapper).mode & 0o777).toBe(0o700);
    const script = readFileSync(wrapper, "utf-8");
    expect(script).toContain(`export ${LAUNCH_TOKEN_ENV}='${TOKEN}'`);
    expect(script).toContain("exec 'node' '/opt/agend/mcp-server.js'");
  });

  it("on upgrade, drops the token from this Fleet's old entries and leaves foreign entries alone", () => {
    const sibling = { type: "local", command: ["node", "x.js"], environment: { AGEND_SOCKET_PATH: join(instances, "other", "channel.sock"), [LAUNCH_TOKEN_ENV]: "cd".repeat(32), KEEP: "1" } };
    const foreign = { type: "local", command: ["node", "y.js"], environment: { AGEND_SOCKET_PATH: join(root, "elsewhere", "inst", "channel.sock"), [LAUNCH_TOKEN_ENV]: "ef".repeat(32) } };
    const own = { type: "local", command: ["my-server"], environment: { [LAUNCH_TOKEN_ENV]: "mine" } };
    writeFileSync(join(work, "opencode.json"), JSON.stringify({ mcp: { "agend-other": sibling, "agend-foreign": foreign, mine: own } }));
    new OpenCodeBackend(instanceDir).writeConfig(config());
    const mcp = JSON.parse(readFileSync(join(work, "opencode.json"), "utf-8")).mcp;
    expect(mcp["agend-other"].environment).toEqual({ AGEND_SOCKET_PATH: sibling.environment.AGEND_SOCKET_PATH, KEEP: "1" });
    expect(mcp["agend-foreign"]).toEqual(foreign);
    expect(mcp.mine).toEqual(own);
  });

  it("cleanup removes the wrapper with the entry", () => {
    const backend = new OpenCodeBackend(instanceDir), cfg = config();
    backend.writeConfig(cfg);
    backend.cleanup(cfg);
    expect(existsSync(opencodeWrapperPath(instanceDir, "agend"))).toBe(false);
    expect(JSON.parse(readFileSync(join(work, "opencode.json"), "utf-8")).mcp["agend-oc-worker"]).toBeUndefined();
  });
});

describe("agy's environment carries only the token file path", () => {
  let home: string, agendHome: string, instanceDir: string, workspace: string;
  const config = (overrides: Partial<CliBackendConfig> = {}): CliBackendConfig => ({
    workingDirectory: workspace, instanceDir, instanceName: "agy-worker", agentMode: "mcp", instructions: "# Fleet",
    mcpServers: { agend: { command: "node", args: ["/opt/agend/mcp-server.js"],
      env: { AGEND_SOCKET_PATH: join(instanceDir, "channel.sock"), [LAUNCH_TOKEN_ENV]: TOKEN } } },
    ...overrides,
  });
  beforeEach(() => {
    home = join(root, "home"); agendHome = join(root, "agend-home");
    instanceDir = join(agendHome, "instances", "agy-worker"); workspace = join(root, "agy-work");
    mkdirSync(instanceDir, { recursive: true });
  });

  it("the env wrapper exports the 0600 token file path, never the token", () => {
    const backend = new AntigravityBackend(instanceDir, home, agendHome);
    backend.writeConfig(config());
    const wrapper = readFileSync(join(instanceDir, "agy-mcp-env.sh"), "utf-8");
    expect(wrapper).not.toContain(TOKEN);
    expect(wrapper).not.toMatch(new RegExp(`export ${LAUNCH_TOKEN_ENV}=`));
    const file = join(instanceDir, "agy-launch-token");
    expect(wrapper).toContain(`export ${LAUNCH_TOKEN_FILE_ENV}='${file}'`);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(takeLaunchToken({ [LAUNCH_TOKEN_FILE_ENV]: file })).toBe(TOKEN);
    const mcpConfig = readFileSync(join(home, ".gemini", "config", "mcp_config.json"), "utf-8");
    expect(mcpConfig).not.toContain(TOKEN);
  });

  it("a launch without a token, CLI mode and cleanup leave no token file", () => {
    const backend = new AntigravityBackend(instanceDir, home, agendHome), file = join(instanceDir, "agy-launch-token");
    backend.writeConfig(config());
    backend.writeConfig(config({ mcpServers: { agend: { command: "node", args: ["/opt/agend/mcp-server.js"], env: { AGEND_SOCKET_PATH: join(instanceDir, "channel.sock") } } } }));
    expect(existsSync(file)).toBe(false);
    expect(readFileSync(join(instanceDir, "agy-mcp-env.sh"), "utf-8")).not.toContain(LAUNCH_TOKEN_FILE_ENV);
    backend.writeConfig(config());
    backend.writeConfig(config({ agentMode: "cli", mcpServers: {} }));
    expect(existsSync(file)).toBe(false);
    backend.writeConfig(config());
    backend.cleanup(config());
    expect(existsSync(file)).toBe(false);
  });
});
