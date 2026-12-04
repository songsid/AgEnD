import { afterEach, describe, expect, it, vi } from "vitest";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import yaml from "js-yaml";
import { CodexBackend } from "../src/backend/codex.js";
import type { CliBackendConfig } from "../src/backend/types.js";
import { FleetManager } from "../src/fleet-manager.js";
import { CreateInstanceArgs } from "../src/outbound-schemas.js";

const dirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("create_instance backend_options", () => {
  it.each(["claude-code", "codex"] as const)("preserves the explicit shared %s choice across fleet.yaml reload", async backend => {
    const dataDir = makeTempDir("agend-create-shared-login-");
    const projectDir = makeTempDir("agend-create-shared-login-project-");
    const configPath = join(dataDir, "fleet.yaml");
    writeFileSync(configPath, yaml.dump({
      channel: { type: "telegram", mode: "topic", bot_token_env: "T", group_id: -100, access: { mode: "locked", allowed_users: [1] } },
      defaults: { backend_options: { [backend]: { credential_profile: "fleet-account" } } },
      instances: {},
    }));
    const fm = new FleetManager(dataDir);
    fm.loadConfig(configPath);
    vi.spyOn(fm, "createForumTopic").mockResolvedValue("901");
    vi.spyOn(fm.lifecycle, "start").mockResolvedValue(undefined);
    vi.spyOn(fm, "connectIpcToInstance").mockResolvedValue(undefined);
    const respond = vi.fn();
    await fm.lifecycle.handleCreate(CreateInstanceArgs.parse({
      directory: projectDir, topic_name: "shared-worker", backend,
      backend_options: { [backend]: { credential_profile: "default" } },
    }), respond);
    expect(respond.mock.calls[0]?.[0]).toMatchObject({ success: true, name: "shared-worker-t901" });
    expect(readFileSync(configPath, "utf8")).toContain("credential_profile: default");
    fm.loadConfig(configPath);
    expect(fm.credentialProfileOf("shared-worker-t901", backend)).toBeNull();
    expect(existsSync(join(dataDir, "credential-profiles"))).toBe(false);
  });

  it("persists a Codex custom provider and passes it to the launch command", async () => {
    const dataDir = makeTempDir("agend-create-backend-options-");
    const projectDir = makeTempDir("agend-create-backend-options-project-");
    const configPath = join(dataDir, "fleet.yaml");
    // #2910: a chat fleet (a channel), where create_instance makes a topic; with none the fleet is web-only.
    writeFileSync(configPath, "channel:\n  type: telegram\n  mode: topic\n  bot_token_env: T\n  group_id: -100\n  access: { mode: locked, allowed_users: [1] }\ninstances: {}\n");

    const fm = new FleetManager(dataDir);
    fm.loadConfig(configPath);
    vi.spyOn(fm, "createForumTopic").mockResolvedValue("901");
    vi.spyOn(fm.lifecycle, "start").mockResolvedValue(undefined);
    vi.spyOn(fm, "connectIpcToInstance").mockResolvedValue(undefined);

    // Parse through the production MCP schema first: this catches a schema
    // that documents backend_options but accidentally strips it before the
    // lifecycle handler receives the arguments.
    const args = CreateInstanceArgs.parse({
      directory: projectDir,
      topic_name: "glm-worker",
      backend: "codex",
      model: "GLM-5.2",
      backend_options: { codex: { provider: "glm" } },
    });
    let result: unknown;
    let error: string | undefined;
    await fm.lifecycle.handleCreate(args, (value, message) => {
      result = value;
      error = message;
    });

    expect(error).toBeUndefined();
    expect(result).toMatchObject({ success: true, name: "glm-worker-t901", topic_id: "901" });

    const saved = yaml.load(readFileSync(configPath, "utf-8")) as {
      instances: Record<string, {
        working_directory: string;
        model?: string;
        backend_options?: Record<string, Record<string, unknown>>;
      }>;
    };
    const instance = saved.instances["glm-worker-t901"];
    expect(instance.backend_options).toEqual({ codex: { provider: "glm" } });
    // create_instance builds an effective runtime object, but persistence must
    // not serialize AgEnD's built-in defaults as per-instance boilerplate.
    expect(instance).not.toHaveProperty("restart_policy");
    expect(instance).not.toHaveProperty("context_guardian");
    expect(instance).not.toHaveProperty("terminal");
    expect(instance).not.toHaveProperty("log_level");
    expect(instance).not.toHaveProperty("mcp_auto_restart");

    const backend = new CodexBackend(fm.getInstanceDir("glm-worker-t901"));
    const commandConfig: CliBackendConfig = {
      workingDirectory: instance.working_directory,
      instanceDir: fm.getInstanceDir("glm-worker-t901"),
      instanceName: "glm-worker-t901",
      mcpServers: {},
      model: instance.model,
      backendOptions: instance.backend_options?.codex,
    };
    expect(backend.buildCommand(commandConfig)).toContain(`-c 'model_provider="glm"'`);
  });
});
