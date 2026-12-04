import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import Database from "better-sqlite3";
import { validateFleetConfig } from "../src/config-validator.js";
import { credentialHomeSpec, instanceCredentialProfile, prepareCredentialProfileHome } from "../src/backend/credential-profile.js";
import { outboundHandlers } from "../src/outbound-handlers.js";
import type { OutboundContext } from "../src/outbound-handlers.js";

const dirs: string[] = [];
const envBackup = { ...process.env };

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "agend-profile-general-"));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  if (envBackup.XDG_DATA_HOME === undefined) delete process.env.XDG_DATA_HOME;
  else process.env.XDG_DATA_HOME = envBackup.XDG_DATA_HOME;
  vi.restoreAllMocks();
});

// ── The config the operator (or General) writes ─────────────────────────────

function fleetWith(options: unknown) {
  return {
    defaults: {},
    instances: {
      worker: { working_directory: "/tmp/w", backend: "kiro-cli", backend_options: options },
    },
  };
}

describe("a profile is checked where it is entered", () => {
  it("accepts a plain name", () => {
    const result = validateFleetConfig(fleetWith({ "kiro-cli": { credential_profile: "work" } }));

    expect(result.errors).toEqual([]);
  });

  it("refuses a name that would leave its directory, before anything spawns", () => {
    // Without this the value is only checked at launch, so a typo surfaces
    // minutes later as a failed start rather than as a rejected edit.
    const result = validateFleetConfig(fleetWith({ "kiro-cli": { credential_profile: "../../etc" } }));

    expect(result.errors.map(e => e.path)).toContain("instances.worker.backend_options.kiro-cli.credential_profile");
    expect(result.valid).toBe(false);
  });

  it("refuses a value that is not a string", () => {
    // String(42) and String(true) are perfectly good directory names, which is
    // exactly the problem.
    for (const value of [42, true, ["work"], { name: "work" }]) {
      const result = validateFleetConfig(fleetWith({ "kiro-cli": { credential_profile: value } }));
      expect(result.errors.map(e => e.message).join(" "), JSON.stringify(value)).toContain("must be a string");
    }
  });

  it("warns, rather than fails, for a backend that has no profiles yet", () => {
    const result = validateFleetConfig(fleetWith({ opencode: { credential_profile: "work" } }));

    expect(result.errors).toEqual([]);
    expect(result.warnings.map(w => w.message).join(" ")).toContain("no credential home yet");
  });
});

// ── The directory the profile lives in ──────────────────────────────────────

describe("a linked directory level is refused", () => {
  function sharedRoot(): string {
    const root = tempDir();
    mkdirSync(join(root, "kiro-cli"), { recursive: true });
    writeFileSync(join(root, "kiro-cli", "data.sqlite3"), "shared-login");
    return root;
  }

  it("refuses when the profile directory is a link to the shared home", () => {
    // mkdir -p follows the link and succeeds, and the store at the far end is a
    // real file, so nothing below this notices. Starting would bill the wrong
    // account while looking isolated.
    const root = sharedRoot();
    process.env.XDG_DATA_HOME = root;
    const home = join(tempDir(), "work");
    symlinkSync(root, home, "dir");

    expect(() => prepareCredentialProfileHome(credentialHomeSpec("kiro-cli")!, home))
      .toThrow(/is a symlink, so it is not isolated/);
  });

  it("refuses when only the store directory inside it is a link", () => {
    const root = sharedRoot();
    process.env.XDG_DATA_HOME = root;
    const home = join(tempDir(), "work");
    mkdirSync(home, { recursive: true });
    symlinkSync(join(root, "kiro-cli"), join(home, "kiro-cli"), "dir");

    expect(() => prepareCredentialProfileHome(credentialHomeSpec("kiro-cli")!, home))
      .toThrow(/is a symlink, so it is not isolated/);
  });

  it("leaves a real file sitting where a shared cache would go", () => {
    // "Never replaces" was only shown for a directory; a file is the other half.
    const root = sharedRoot();
    writeFileSync(join(root, "kiro-cli", "bun"), "shared-bun");
    process.env.XDG_DATA_HOME = root;
    const spec = credentialHomeSpec("kiro-cli")!;
    const home = join(tempDir(), "work");
    mkdirSync(join(home, "kiro-cli"), { recursive: true });
    writeFileSync(join(home, "kiro-cli", "bun"), "private-bun");

    prepareCredentialProfileHome(spec, home);

    expect(readFileSync(join(home, "kiro-cli", "bun"), "utf8")).toBe("private-bun");
  });
});

// ── What General actually calls ─────────────────────────────────────────────

/**
 * A kiro store with a login in it, where a profile switch will look for one.
 *
 * Switching to a profile nobody has logged into is refused, so a test about
 * anything else has to have logged in first — exactly as a user would.
 */
function loginProfile(dataDir: string, profile: string): void {
  const store = join(dataDir, "credential-profiles", "kiro-cli", profile, "kiro-cli");
  mkdirSync(store, { recursive: true });
  const db = new Database(join(store, "data.sqlite3"));
  db.exec("CREATE TABLE auth_kv (key TEXT PRIMARY KEY, value TEXT)");
  db.prepare("INSERT INTO auth_kv (key, value) VALUES (?, ?)").run(
    "kirocli:odic:token",
    JSON.stringify({ access_token: "token", expires_at: new Date(Date.now() + 3_600_000).toISOString() }),
  );
  db.close();
}

/** The two subscriptions these tests move agents between are already logged in. */
const LOGGED_IN_PROFILES = ["work", "personal"];

function outboundContext(instance: Record<string, unknown>, status: "running" | "paused" | "stopped" = "running") {
  const restartSingleInstance = vi.fn(async () => {});
  const saveFleetConfig = vi.fn();
  const dataDir = tempDir();
  for (const profile of LOGGED_IN_PROFILES) loginProfile(dataDir, profile);
  const daemons = new Map<string, { collectHandoverContext(): string }>();
  const delivered: Array<Record<string, unknown>> = [];
  const instanceIpcClients = new Map<string, { send(msg: Record<string, unknown>): void }>();
  instanceIpcClients.set("worker", { send: msg => { delivered.push(msg); } });
  const ctx = {
    dataDir,
    fleetConfig: { defaults: {}, instances: { worker: instance } },
    classicChannels: { getAll: () => [] },
    saveFleetConfig,
    restartSingleInstance,
    lifecycle: { daemons, isPaused: () => status === "paused" },
    instanceIpcClients,
    getInstanceStatus: () => status,
    logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
  } as unknown as OutboundContext;
  return { ctx, restartSingleInstance, saveFleetConfig, instance, dataDir, daemons, delivered };
}

async function call(ctx: OutboundContext, tool: string, args: unknown): Promise<Record<string, unknown>> {
  let result: unknown = null;
  let error: string | undefined;
  let settled: (() => void) | null = null;
  const done = new Promise<void>(resolve => { settled = resolve; });
  await outboundHandlers.get(tool)!(ctx, args as never, (r, e) => {
    result = r; error = e; settled?.();
  }, {} as never);
  // The handler may answer from a promise callback rather than inline.
  await Promise.race([done, new Promise(r => setTimeout(r, 200))]);
  if (error) throw new Error(error);
  return result as Record<string, unknown>;
}

describe("moving an agent to another subscription", () => {
  it.each(["claude-code", "codex"])("lets %s explicitly use the shared login over a named fleet default", async backend => {
    const { ctx, instance, saveFleetConfig, dataDir } = outboundContext({
      working_directory: "/tmp/w", backend, backend_options: { [backend]: { credential_profile: "work" } },
    }, "stopped");
    const defaults = ctx.fleetConfig!.defaults;
    defaults.backend_options = { [backend]: { credential_profile: "fleet-account" } };
    const inheritedHome = join(dataDir, "credential-profiles", backend, "fleet-account");
    mkdirSync(inheritedHome, { recursive: true });
    if (backend === "codex") writeFileSync(join(inheritedHome, "auth.json"), JSON.stringify({ tokens: { access_token: "fixture" } }));
    else writeFileSync(join(inheritedHome, ".claude.json"), JSON.stringify({ oauthAccount: { accountUuid: "fixture" } }));
    await call(ctx, "update_instance_config", {
      name: "worker", config: { backend_options: { [backend]: { credential_profile: "default" } } },
    });
    expect(saveFleetConfig).toHaveBeenCalledOnce();
    expect(instanceCredentialProfile(instance, defaults, backend)).toBeNull();
    expect(instanceCredentialProfile(undefined, defaults, backend)).toBe("fleet-account");
    await call(ctx, "update_instance_config", {
      name: "worker", config: { backend_options: { [backend]: { credential_profile: null } } },
    });
    expect(instanceCredentialProfile(instance, defaults, backend)).toBe("fleet-account");
  });

  it("writes the profile and restarts, because the CLI reads it at launch", async () => {
    const { ctx, restartSingleInstance, saveFleetConfig, instance } = outboundContext({
      working_directory: "/tmp/w", backend: "kiro-cli",
    });

    const result = await call(ctx, "update_instance_config", {
      name: "worker",
      config: { backend_options: { "kiro-cli": { credential_profile: "personal" } } },
    });

    expect(instance.backend_options).toEqual({ "kiro-cli": { credential_profile: "personal" } });
    expect(saveFleetConfig).toHaveBeenCalled();
    // Saving without restarting would report a switch that has not happened.
    // freshStart because the new store has no conversation for this directory:
    // resuming can only spend the 60s resume budget waiting for nothing.
    expect(restartSingleInstance).toHaveBeenCalledWith("worker", { freshStart: true });
    expect(result).toMatchObject({
      success: true,
      restarted: true,
      credential_profile_switched: true,
      conversation_carried_over: false,
    });
  });

  it("merges per backend instead of replacing the whole map", async () => {
    const { ctx, instance } = outboundContext({
      working_directory: "/tmp/w", backend: "kiro-cli",
      backend_options: { codex: { provider: "glm" }, "kiro-cli": { credential_profile: "work" } },
    });

    await call(ctx, "update_instance_config", {
      name: "worker",
      config: { backend_options: { "kiro-cli": { credential_profile: "personal" } } },
    });

    expect(instance.backend_options).toEqual({
      codex: { provider: "glm" },
      "kiro-cli": { credential_profile: "personal" },
    });
  });

  it("merges inside a backend namespace too, so a sibling option survives", async () => {
    // The tool is a merge-patch. Replacing the namespace would drop whatever
    // else that backend was configured with — today there is little else to
    // drop, which is exactly when this stops being noticed.
    const { ctx, instance } = outboundContext({
      working_directory: "/tmp/w", backend: "kiro-cli",
      backend_options: { "kiro-cli": { credential_profile: "work", kiro_future_option: "keep me" } },
    });

    await call(ctx, "update_instance_config", {
      name: "worker",
      config: { backend_options: { "kiro-cli": { credential_profile: "personal" } } },
    });

    expect(instance.backend_options).toEqual({
      "kiro-cli": { credential_profile: "personal", kiro_future_option: "keep me" },
    });
  });

  it("does not restart when the value did not actually change", async () => {
    const { ctx, restartSingleInstance } = outboundContext({
      working_directory: "/tmp/w", backend: "kiro-cli",
      backend_options: { "kiro-cli": { credential_profile: "work" } },
    });

    const result = await call(ctx, "update_instance_config", {
      name: "worker",
      config: { backend_options: { "kiro-cli": { credential_profile: "work" } } },
    });

    expect(restartSingleInstance).not.toHaveBeenCalled();
    expect(result).not.toHaveProperty("restarted");
  });

  it("leaves the other fields alone, and does not restart for them", async () => {
    const { ctx, restartSingleInstance, instance } = outboundContext({
      working_directory: "/tmp/w", backend: "kiro-cli",
    });

    await call(ctx, "update_instance_config", { name: "worker", config: { description: "a role" } });

    expect(instance.description).toBe("a role");
    expect(restartSingleInstance).not.toHaveBeenCalled();
  });

  it("refuses a bad profile name: nothing saved, nothing restarted", async () => {
    // The write path used to skip validation entirely, so a typo was saved and
    // then — because a changed option restarts the instance — the agent was
    // restarted into a spawn that could only fail.
    for (const bad of ["../../etc", "a b", 42, true]) {
      const { ctx, restartSingleInstance, saveFleetConfig, instance } = outboundContext({
        working_directory: "/tmp/w", backend: "kiro-cli",
      });

      await expect(call(ctx, "update_instance_config", {
        name: "worker",
        config: { backend_options: { "kiro-cli": { credential_profile: bad } } },
      }), JSON.stringify(bad)).rejects.toThrow(/Rejected/);

      expect(instance.backend_options, JSON.stringify(bad)).toBeUndefined();
      expect(saveFleetConfig).not.toHaveBeenCalled();
      expect(restartSingleInstance).not.toHaveBeenCalled();
    }
  });

  it("puts back what it had when it refuses", async () => {
    const { ctx, instance } = outboundContext({
      working_directory: "/tmp/w", backend: "kiro-cli", description: "before",
      backend_options: { "kiro-cli": { credential_profile: "work" } },
    });

    await expect(call(ctx, "update_instance_config", {
      name: "worker",
      config: { description: "after", backend_options: { "kiro-cli": { credential_profile: "bad name" } } },
    })).rejects.toThrow(/Rejected/);

    expect(instance.backend_options).toEqual({ "kiro-cli": { credential_profile: "work" } });
    expect(instance.description).toBe("before");
  });

  it("still allows an edit to a fleet that was already invalid", async () => {
    // Only errors this edit introduces count; otherwise one pre-existing
    // problem would freeze every instance's config.
    const { ctx, saveFleetConfig } = outboundContext({ working_directory: "/tmp/w", backend: "kiro-cli" });
    (ctx.fleetConfig as unknown as { instances: Record<string, unknown> }).instances.broken = { backend: "not-a-backend" };

    const result = await call(ctx, "update_instance_config", {
      name: "worker",
      config: { backend_options: { "kiro-cli": { credential_profile: "personal" } } },
    });

    expect(result).toMatchObject({ success: true });
    expect(saveFleetConfig).toHaveBeenCalled();
  });

  it("counts a new problem at a path that already had a different one", async () => {
    // The difference is keyed by path and message. Keying by path alone would
    // let an edit that replaces one error with another pass as "nothing new".
    const { ctx, saveFleetConfig } = outboundContext({ working_directory: "/tmp/w", backend: "kiro-cli" });
    const instances = (ctx.fleetConfig as unknown as { instances: Record<string, unknown> }).instances;
    // Pre-existing error on the very path the edit will also break, but with a
    // different message: backend_options must be a mapping.
    instances.worker = { working_directory: "/tmp/w", backend: "kiro-cli", backend_options: { "kiro-cli": { credential_profile: 42 } } };

    await expect(call(ctx, "update_instance_config", {
      name: "worker",
      config: { backend_options: { "kiro-cli": { credential_profile: "bad name" } } },
    })).rejects.toThrow(/must match/);
    expect(saveFleetConfig).not.toHaveBeenCalled();
  });

  it("sends an agent back to the default login with null", async () => {
    // A merge cannot express removal, and a stored null would be neither a
    // profile nor absent.
    const { ctx, instance, restartSingleInstance } = outboundContext({
      working_directory: "/tmp/w", backend: "kiro-cli",
      backend_options: { "kiro-cli": { credential_profile: "work" } },
    });

    const result = await call(ctx, "update_instance_config", {
      name: "worker",
      config: { backend_options: { "kiro-cli": { credential_profile: null } } },
    });

    expect(instance.backend_options).toEqual({});
    expect(result).toMatchObject({ restarted: true });
    expect(restartSingleInstance).toHaveBeenCalled();
  });

  it("does not start a paused or stopped agent to apply a new profile", async () => {
    // Switching a sleeping agent's subscription must not wake it;
    // restartSingleInstance is stop-then-start and would.
    for (const status of ["paused", "stopped"] as const) {
      const { ctx, restartSingleInstance, saveFleetConfig } = outboundContext(
        { working_directory: "/tmp/w", backend: "kiro-cli" }, status,
      );

      const result = await call(ctx, "update_instance_config", {
        name: "worker",
        config: { backend_options: { "kiro-cli": { credential_profile: "personal" } } },
      });

      expect(restartSingleInstance, status).not.toHaveBeenCalled();
      expect(saveFleetConfig).toHaveBeenCalled();
      expect(result).toMatchObject({ restarted: false });
      expect(String(result.note)).toContain(status);
    }
  });

  it("answers only after the restart has finished", async () => {
    // A reply that arrives first would tell the user the switch is done while
    // the old CLI is still running.
    let release!: () => void;
    const { ctx, restartSingleInstance } = outboundContext({ working_directory: "/tmp/w", backend: "kiro-cli" });
    restartSingleInstance.mockImplementation(() => new Promise<void>(resolve => { release = () => resolve(); }));
    const order: string[] = [];

    const pending = call(ctx, "update_instance_config", {
      name: "worker",
      config: { backend_options: { "kiro-cli": { credential_profile: "personal" } } },
    }).then(result => { order.push("responded"); return result; });

    await new Promise(r => setTimeout(r, 50));
    expect(order).toEqual([]);
    order.push("restart finished");
    release();

    await expect(pending).resolves.toMatchObject({ restarted: true });
    expect(order).toEqual(["restart finished", "responded"]);
  });

  it("reports a failed restart instead of claiming the switch happened", async () => {
    const { ctx, restartSingleInstance } = outboundContext({ working_directory: "/tmp/w", backend: "kiro-cli" });
    restartSingleInstance.mockRejectedValue(new Error("tmux is gone"));

    const result = await call(ctx, "update_instance_config", {
      name: "worker",
      config: { backend_options: { "kiro-cli": { credential_profile: "personal" } } },
    });

    expect(result).toMatchObject({ restarted: false });
    expect(String(result.warning)).toContain("tmux is gone");
  });
});

describe("the General skill", () => {
  const skill = readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), "..", "src", "general-knowledge", "skills", "credential-profiles", "SKILL.md"),
    "utf8",
  );

  it("is loadable by General", () => {
    expect(skill).toMatch(/^---\nname: credential-profiles\n/);
    expect(skill).toContain("roles: [general]");
  });

  it("tells General the two things it can do and the tool for each", () => {
    expect(skill).toContain("create_instance");
    expect(skill).toContain("update_instance_config");
    expect(skill).toContain("credential_profile");
  });

  it("warns about the three things that surprise a user", () => {
    // A profile nobody logged into, a restart that drops the conversation, and
    // two profiles on one billing account adding up to nothing.
    expect(skill).toMatch(/log ?in/i);
    expect(skill).toContain("restart");
    expect(skill).toMatch(/billing account|do not double/i);
  });

  it("says what no profile means, rather than leaving it blank", () => {
    expect(skill).toContain("the default login");
  });

  it("gives a login command that works when AGEND_HOME is not the default", () => {
    expect(skill).toContain("${AGEND_HOME:-$HOME/.agend}");
    expect(skill).not.toMatch(/XDG_DATA_HOME=~\/\.agend/);
    // A "~" in the default of a quoted ${…:-…} is never expanded (bash and sh): the login would go to "./~" (#1706).
    expect(skill).not.toContain(":-~");
  });

  it("tells the agent to relay the refusal's own command, not one it assembled (claude names its Keychain item after the path)", () => {
    expect(skill).toMatch(/relay the command from the refusal, character for\s+character/);
  });

  // A General asked 「怎麼更換 codex profile 並接續 session」 never loaded this skill and told the user to resume by hand.
  it("its description triggers on switching a profile, account or login and on keeping the session — in English and Chinese, on one line", () => {
    const description = /^description: (.*)$/m.exec(skill)![1]!;
    for (const words of ["profile", "credential profile", "account", "login", "codex", "claude-code", "kiro-cli", "session", "換帳號", "換 profile", "切換 codex/claude/kiro 登入", "接續 session"]) {
      expect(description, words).toContain(words);
    }
    expect(description.length).toBeLessThan(600);
    expect(skill.slice(0, skill.indexOf("\n---", 4))).toMatch(/^---\nname: credential-profiles\ndescription: [^\n]+\nroles: \[general\]$/);
  });

  it("shows the codex call, and says not to resume a codex session by hand", () => {
    const move = skill.slice(skill.indexOf("## Move an existing agent"), skill.indexOf("## Move an agent back"));
    expect(move).toContain("config: { backend_options: { codex: { credential_profile: \"personal\" } } },");
    expect(move).toMatch(/Do not run `codex resume <id>` by hand/);
  });

  it("session-management sends a profile or login switch here, at the top of each backend section that has profiles", () => {
    const sm = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "src", "general-knowledge", "skills", "session-management", "SKILL.md"), "utf8");
    const pointer = "Switching an agent's profile or login and keeping its session → the `credential-profiles` skill (update_instance_config); never resume by hand.";
    for (const backend of ["kiro-cli", "claude-code", "codex"]) expect(sm, backend).toContain(`\n## ${backend}\n\n${pointer}\n`);
    expect(sm.split(pointer).length - 1, "only where a profile exists (not grok or antigravity)").toBe(3);
  });

  it("says how to go back to the default login", () => {
    expect(skill).toContain("credential_profile\": \"default\"");
    expect(skill).toContain("`null` removes the override");
  });

  it("says moving a Codex agent copies no files, and not to copy its state by hand", () => {
    const move = skill.slice(skill.indexOf("## Move an existing agent"), skill.indexOf("## Move an agent back"));
    expect(move).toMatch(/Codex — copy nothing/);
    expect(move).toContain("auth.json");
    expect(move).toContain("state_5.sqlite");
    expect(move).toMatch(/cx\//);
    expect(move).toMatch(/JSONL/);
    expect(move).toMatch(/does not relocate or copy/);
    expect(move).toMatch(/already has its own `state_5\.sqlite`/);
    expect(move).toMatch(/do not restart it again/);
    expect(move).toMatch(/not a check that the new process opened the same thread/);
    expect(move).not.toMatch(/resumes the same thread/);
    expect(move).toMatch(/Never[\s\S]{0,80}copy `state_5\.sqlite`/);
    expect(move).not.toMatch(/has not been tested yet/);
    expect(move).toMatch(/Claude Code — copy nothing yourself/);
    expect(move).toMatch(/Kiro — copy nothing/);
    expect(move).toContain("data.sqlite3");
    expect(move).toMatch(/Never\s+hand-edit `fleet\.yaml`/);
  });
});
