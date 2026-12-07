import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { KiroBackend, type KiroCliCompatibility } from "../src/backend/kiro.js";
import type { CliBackendConfig } from "../src/backend/types.js";

// S-352 F7: buildCommand clears the previous launch's state before it can refuse, so a refused build leaves nothing
// for agentSwitch, transcriptLaunch, sessionProof or the carry check to read.

const COMPAT_3: KiroCliCompatibility = {
  version: "kiro-cli 3.0.0", supportsLegacyUi: false, supportsTui: true, supportsV3: true,
  agentEngines: ["v2", "v3"], supportsEffortFlag: true, supportsInstanceAgent: true, source: "help",
};
type LaunchState = { activePlan: unknown; activeSpec: unknown; activeInstance: unknown };

describe("a kiro build that is refused", () => {
  let home: string;
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "agend-kiro-launch-state-"));
    vi.stubEnv("AGEND_HOME", join(home, "agend"));
    vi.stubEnv("XDG_DATA_HOME", join(home, "xdg"));
  });
  afterEach(() => { vi.unstubAllEnvs(); rmSync(home, { recursive: true, force: true }); });
  const config = (over: Partial<CliBackendConfig> = {}) => ({ workingDirectory: home, instanceDir: home, instanceName: "k", mcpServers: {}, ...over }) as CliBackendConfig;

  it("leaves no plan, agent spec, instance or log launch from the build before it", async () => {
    const backend = new KiroBackend(home, COMPAT_3);
    const state = backend as unknown as LaunchState;
    // The daemon's order for a real launch: prepare, write, build.
    const built = config({ kiroUi: "tui" });
    await backend.prepareLaunch(built); backend.writeConfig(built); backend.buildCommand(built);
    expect(state.activePlan).not.toBeNull(); expect(state.activeSpec).not.toBeNull(); expect(state.activeInstance).toBe("k");
    expect(backend.logLaunch()).not.toBeNull();
    // A 3.x binary refuses the classic UI, so this build throws in assertLaunchSupported, after the previous launch's state.
    expect(() => backend.buildCommand(config({ kiroUi: "legacy" }))).toThrow();
    expect(state.activePlan).toBeNull(); expect(state.activeSpec).toBeNull(); expect(state.activeInstance).toBeNull();
    expect(backend.logLaunch()).toBeNull();
  });
});
