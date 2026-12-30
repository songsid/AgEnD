/** M-5929: Codex agents without approvals do not install a skill's MCP server on their own. */
import { describe, expect, it } from "vitest";
import { CodexBackend } from "../src/backend/codex.js";
import type { CliBackendConfig } from "../src/backend/types.js";

const OFF = " -c features.skill_mcp_dependency_install=false";
const command = (more: Partial<CliBackendConfig> = {}): string => new CodexBackend("/tmp/agend-codex-m5929")
  .buildCommand({ workingDirectory: "/tmp", instanceDir: "/tmp/agend-codex-m5929", instanceName: "c", mcpServers: {}, skipResume: true, ...more });

describe("a skill's MCP server is not installed automatically", () => {
  it.each([true, false])("every launch without approvals switches the automatic install off (new conversation: %s)", (skipResume) => {
    for (const skipPermissions of [undefined, true]) {
      const cmd = command({ skipResume, skipPermissions });
      expect(cmd).toContain("--dangerously-bypass-approvals-and-sandbox"); expect(cmd.split(OFF).length).toBe(2);
    }
  });
  it("a launch that asks keeps Codex's own question to the person", () => {
    const cmd = command({ skipPermissions: false });
    expect(cmd).toContain("--ask-for-approval on-request"); expect(cmd).not.toContain("skill_mcp_dependency_install");
  });
  it("stays with the other overrides: on its own it makes Codex ask at start", () => {
    expect(command()).toMatch(/ -c check_for_update_on_startup=false --no-alt-screen -c features\.instant_interrupt=false -c features\.skill_mcp_dependency_install=false$/);
  });
});
