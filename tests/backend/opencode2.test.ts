import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createBackend } from "../../src/backend/factory.js";
import { OpenCode2Backend } from "../../src/backend/opencode2.js";
import * as discovery from "../../src/backend/opencode2-probe.js";
import { UnsupportedCliError, type CliBackendConfig } from "../../src/backend/types.js";
import { KNOWN_BACKENDS } from "../../src/config-validator.js";
import { resolveBackendBinary } from "../../src/backend-availability.js";

const dirs: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "oc2-test-"));
  dirs.push(dir);
  const path = join(dir, "opencode");
  writeFileSync(path, "", { mode: 0o755 });
  vi.spyOn(discovery, "discoverOpenCode2").mockResolvedValue({ path, version: "2.5.1" });
  const config = (name: string): CliBackendConfig => {
    const instanceDir = join(dir, name);
    mkdirSync(instanceDir, { mode: 0o700 });
    return { instanceName: name, workingDirectory: dir, instanceDir, instructions: "fixture",
      model: "local/" + name, mcpServers: { agend: { command: "node", args: ["bridge"], env: { FIXTURE: "local-only" } } } };
  };
  return { dir, path, config };
}

describe("OpenCode 2 host backend", () => {
  it("is selectable separately and only launches a verified binary", async () => {
    const { dir, path, config } = fixture();
    expect(KNOWN_BACKENDS).toContain("opencode2");
    expect(await resolveBackendBinary("opencode2")).toBe(path);
    const backend = createBackend("opencode2", dir) as OpenCode2Backend;
    expect(backend).toBeInstanceOf(OpenCode2Backend);
    vi.mocked(discovery.discoverOpenCode2).mockResolvedValue(null);
    await expect(backend.assertLaunchSupported()).rejects.toThrow(UnsupportedCliError);
    expect(() => backend.buildCommand(config("a"))).toThrow(UnsupportedCliError);
  });

  it("isolates settings, connectors and sessions for agents with a common project", async () => {
    const { dir, config } = fixture();
    const project = join(dir, "opencode.json");
    writeFileSync(project, "unchanged");
    const ids = new Set();
    for (const name of ["one", "two"]) {
      const c = config(name);
      const backend = new OpenCode2Backend(c.instanceDir);
      await backend.assertLaunchSupported();
      backend.writeConfig(c);
      const cmd = backend.buildCommand(c);
      expect(cmd).toContain("--standalone --session ses_");
      expect(cmd).toContain("--auto");
      expect(cmd).not.toMatch(/--model|--continue|local-only/);
      const content = JSON.parse(cmd.match(/OPENCODE_CONFIG_CONTENT='([^']+)'/)![1]!);
      const wrapper = join(c.instanceDir, "mcp-wrapper-agend.sh");
      expect(content).toEqual({ model: "local/" + name, update: "disable", instructions: [join(c.instanceDir, "fleet-instructions.md")],
        mcp: { servers: { agend: { type: "local", command: [wrapper], codemode: false } } } });
      expect(statSync(wrapper).mode & 0o777).toBe(0o700);
      expect(readFileSync(wrapper, "utf8")).toContain("local-only");
      expect(cmd).toContain(backend.getSessionId());
      ids.add(backend.getSessionId());
    }
    expect(ids.size).toBe(2);
    expect(readFileSync(project, "utf8")).toBe("unchanged");
  });

  it("uses only an explicit valid instance session and honors manual permissions", async () => {
    const c = fixture().config("one");
    const backend = new OpenCode2Backend(c.instanceDir);
    const file = join(c.instanceDir, "session-id");
    const id = "ses_" + "a".repeat(26);
    writeFileSync(file, id);
    await backend.assertLaunchSupported();
    backend.writeConfig(c);
    const cmd = backend.buildCommand({ ...c, skipPermissions: false });
    expect(cmd).toContain("--session " + id);
    expect(cmd).not.toContain("--auto");
    expect(backend.buildCommand({ ...c, skipResume: true })).not.toContain(id);
    writeFileSync(file, id + " --continue");
    expect(backend.buildCommand(c)).not.toContain(id);
  });

  it.each(["Allow once   Always allow   Reject", "Allow once   Reject"])("holds a live prompt without selecting an option (%s)", choices => {
    const [dialog] = new OpenCode2Backend("/unused").getRuntimeDialogs();
    const pane = "△ Permission required\nRead file\n" + choices + "   ctrl+f fullscreen  ⇆ select  enter confirm";
    expect(dialog!.isActive!(pane)).toBe(true);
    expect(dialog).toMatchObject({ holdOnly: true, keys: [], blocksDelivery: true, inputBlocked: true });
    expect(dialog!.isActive!(pane + "\nshift+tab agents  ctrl+p commands")).toBe(false);
  });
});
