import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AntigravityBackend } from "../src/backend/antigravity.js";
import type { CliBackendConfig } from "../src/backend/types.js";
import { CODEX_PROJECT_DOC_MAX_BYTES, INSTRUCTION_FILE_WARN_BYTES, instructionFileSizes } from "../src/instruction-file-sizes.js";

const EXPECTED_AGY_EAGER_TOOLS = {
  reply: { eager: true },
  react: { eager: true },
  send_to_instance: { eager: true },
  report_result: { eager: true },
  delivery_status: { eager: true },
};

describe("M-4841: Antigravity 24,000 B instruction budget and eager core MCP tools", () => {
  let root: string;
  let home: string;
  let workspace: string;
  let instanceDir: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "agend-m4841-"));
    home = join(root, "home");
    workspace = join(root, "workspace");
    instanceDir = join(root, "instance");
    mkdirSync(home, { recursive: true });
    mkdirSync(workspace, { recursive: true });
    mkdirSync(instanceDir, { recursive: true });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    rmSync(root, { recursive: true, force: true });
  });

  function makeConfig(overrides: Partial<CliBackendConfig> = {}): CliBackendConfig {
    return {
      instanceName: "agy-dev-1",
      workingDirectory: workspace,
      instanceDir,
      instructions: "# AgEnD Fleet Context\nYou are agy-dev-1.",
      mcpServers: {
        agend: {
          command: "node",
          args: ["/opt/agend/dist/channel/mcp-server.js"],
          env: { AGEND_SOCKET_PATH: join(instanceDir, "channel.sock") },
        },
      },
      agentMode: "mcp",
      ...overrides,
    };
  }

  describe("instructionFileSizes antigravity per-file budget", () => {
    it("caps .agents/AGENTS.md at agy 1.6.1's 24,000-byte limit with truncates: true", () => {
      const agentsDir = join(workspace, ".agents");
      mkdirSync(agentsDir, { recursive: true });
      const file = join(agentsDir, "AGENTS.md");

      writeFileSync(file, "a".repeat(24_000));
      const atLimit = instructionFileSizes({ working_directory: workspace }, "antigravity");
      expect(atLimit.files).toEqual([
        { label: ".agents/AGENTS.md", kind: "file", bytes: 24_000, limit: 24_000, truncates: true },
      ]);
      expect(atLimit.total).toBe(24_000);

      writeFileSync(file, "a".repeat(24_001));
      const overLimit = instructionFileSizes(
        { working_directory: workspace, systemPrompt: "Be concise.", operations: "Tests are routine." },
        "antigravity",
      );
      expect(overLimit.files[0]).toEqual({
        label: ".agents/AGENTS.md",
        kind: "file",
        bytes: 24_001,
        limit: 24_000,
        truncates: true,
      });
      expect(overLimit.files[0]!.bytes > overLimit.files[0]!.limit).toBe(true);
      expect(overLimit.total).toBe(24_001);
      expect(overLimit.files.filter(f => f.kind === "inline").map(f => f.includedIn)).toEqual([
        ".agents/AGENTS.md",
        ".agents/AGENTS.md",
      ]);
    });

    it("preserves Codex 32 KiB truncating limit and non-truncating 50 KB default for other backends", () => {
      writeFileSync(join(workspace, "AGENTS.md"), "b".repeat(100));
      const codex = instructionFileSizes({ working_directory: workspace }, "codex").files[0];
      expect(codex).toMatchObject({ label: "AGENTS.md", limit: CODEX_PROJECT_DOC_MAX_BYTES, truncates: true });

      const oc2 = instructionFileSizes({ working_directory: workspace }, "opencode2").files[0];
      expect(oc2).toMatchObject({ label: "AGENTS.md", limit: INSTRUCTION_FILE_WARN_BYTES });
      expect(oc2?.truncates).toBeUndefined();
    });
  });

  describe("AntigravityBackend eager MCP tools in mcp_config.json", () => {
    it("marks the 5 core fleet messaging tools eager and leaves other tools lazy", () => {
      const backend = new AntigravityBackend(instanceDir, home, join(root, "agend-home"));
      backend.writeConfig(makeConfig());

      const saved = JSON.parse(readFileSync(join(home, ".gemini", "config", "mcp_config.json"), "utf-8"));
      expect(saved.mcpServers["agend-fleet"]).toEqual({
        command: "node",
        args: ["/opt/agend/dist/channel/agy-mcp-launcher.js"],
        tools: EXPECTED_AGY_EAGER_TOOLS,
      });
      expect(saved.mcpServers["agend-fleet"].forceAllToolsEager).toBeUndefined();
    });

    it("upgrades an older AgEnD-managed agend-fleet entry that lacked tools", () => {
      const configDir = join(home, ".gemini", "config");
      mkdirSync(configDir, { recursive: true });
      writeFileSync(
        join(configDir, "mcp_config.json"),
        JSON.stringify({
          mcpServers: {
            "agend-fleet": {
              command: "node",
              args: ["/opt/agend/dist/channel/agy-mcp-launcher.js"],
            },
            userServer: { command: "npx", args: ["-y", "custom-mcp"] },
          },
        }),
      );

      const backend = new AntigravityBackend(instanceDir, home, join(root, "agend-home"));
      backend.writeConfig(makeConfig());

      const saved = JSON.parse(readFileSync(join(configDir, "mcp_config.json"), "utf-8"));
      expect(saved.mcpServers.userServer).toEqual({ command: "npx", args: ["-y", "custom-mcp"] });
      expect(saved.mcpServers["agend-fleet"].tools).toEqual(EXPECTED_AGY_EAGER_TOOLS);
    });
  });

  describe("AntigravityBackend >24,000 B and multi-instance .agents/AGENTS.md warnings", () => {
    it("emits no launch warning for a single instance at or below 24,000 bytes (including idempotent relaunch)", () => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      const backend = new AntigravityBackend(instanceDir, home, join(root, "agend-home"));
      const cfg = makeConfig({ instructions: "x".repeat(13_000) });

      backend.writeConfig(cfg);
      expect(backend.consumeLaunchWarning()).toBeNull();
      expect(warn).not.toHaveBeenCalled();

      // Re-launching the same instance replaces its own marker block without false overlap warning.
      backend.writeConfig(cfg);
      expect(backend.consumeLaunchWarning()).toBeNull();
      expect(warn).not.toHaveBeenCalled();
    });

    it("warns via consumeLaunchWarning when a single instance pushes .agents/AGENTS.md past 24,000 bytes", () => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      mkdirSync(join(workspace, ".agents"), { recursive: true });
      writeFileSync(join(workspace, ".agents", "AGENTS.md"), "# User rules\n" + "u".repeat(12_000) + "\n");

      const backend = new AntigravityBackend(instanceDir, home, join(root, "agend-home"));
      backend.writeConfig(makeConfig({ instructions: "a".repeat(13_000) }));

      const msg = backend.consumeLaunchWarning();
      expect(msg).not.toBeNull();
      expect(msg).toMatch(/24,000/);
      expect(msg).toContain("AGENTS.md");
      expect(warn).toHaveBeenCalledTimes(1);
    });

    it("warns on multi-instance overlap in .agents/AGENTS.md even under 24,000 bytes, and warns on both when over 24,000 bytes", () => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      const dir1 = join(root, "inst-1");
      const dir2 = join(root, "inst-2");
      mkdirSync(dir1, { recursive: true });
      mkdirSync(dir2, { recursive: true });
      const b1 = new AntigravityBackend(dir1, home, join(root, "agend-home"));
      const b2 = new AntigravityBackend(dir2, home, join(root, "agend-home"));

      // Under 24,000 B total, but two distinct AgEnD instances share .agents/AGENTS.md.
      b1.writeConfig(makeConfig({ instanceName: "agy-alpha", instanceDir: dir1, instructions: "a".repeat(2_000) }));
      expect(b1.consumeLaunchWarning()).toBeNull();

      b2.writeConfig(makeConfig({ instanceName: "agy-beta", instanceDir: dir2, instructions: "b".repeat(2_000) }));
      const overlapOnly = b2.consumeLaunchWarning();
      expect(overlapOnly).not.toBeNull();
      expect(overlapOnly).toContain("agy-alpha");
      expect(overlapOnly).toMatch(/24,000/);

      // Realistic two-instance overlap: 2 * 13 KB > 24,000 B -> warns on both truncation and overlap.
      b1.writeConfig(makeConfig({ instanceName: "agy-alpha", instanceDir: dir1, instructions: "a".repeat(13_000) }));
      b1.consumeLaunchWarning();
      b2.writeConfig(makeConfig({ instanceName: "agy-beta", instanceDir: dir2, instructions: "b".repeat(13_000) }));
      const both = b2.consumeLaunchWarning();
      expect(both).not.toBeNull();
      expect(both).toContain("agy-alpha");
      expect(both).toMatch(/24,000/);
      expect(warn).toHaveBeenCalled();

      // Cleaning up the first instance removes the overlap and brings size back under 24,000 B.
      b1.cleanup(makeConfig({ instanceName: "agy-alpha", instanceDir: dir1 }));
      b2.writeConfig(makeConfig({ instanceName: "agy-beta", instanceDir: dir2, instructions: "b".repeat(13_000) }));
      expect(b2.consumeLaunchWarning()).toBeNull();
    });
  });

  describe("Details panel truncation copy for Antigravity", () => {
    it("registers Antigravity-specific truncation copy locally in panel-details.js (stale-tab safe) in EN and zh-TW without saying Codex", () => {
      const panelSrc = readFileSync(join(process.cwd(), "src/ui/panel-details.js"), "utf-8");
      expect(panelSrc).toMatch(/register\(\s*"agentPage"\s*,/);
      const matches = [...panelSrc.matchAll(/loadedTruncatesAgy:\s*"([^"]+)"/g)].map(m => m[1]!);
      expect(matches).toHaveLength(2);
      for (const line of matches) {
        expect(line).toContain("Antigravity");
        expect(line).not.toContain("Codex");
      }

      // Must not depend on shared agent-page-strings.js (a pre-upgrade tab may have cached an older copy).
      const stringsSrc = readFileSync(join(process.cwd(), "src/ui/agent-page-strings.js"), "utf-8");
      expect(stringsSrc).not.toContain("loadedTruncatesAgy");
    });
  });
});
