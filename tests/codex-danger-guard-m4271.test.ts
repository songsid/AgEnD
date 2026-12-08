/**
 * M-4271: AgEnD's dangerous-command guard for Codex instances — a PreToolUse hook plus its trust record, written into
 * the instance's own config.toml (its CODEX_HOME) only. The hashes below were read from real Codex `hooks/list`
 * (currentHash) on 0.169.0 and 0.174.0 for the same config; scripts/manual/claude-danger-guard-m4269/codex-trust-probe.sh
 * is the offline walk that shows a hook trusted this way runs and denies under approval_policy=never.
 * No test here runs a delete: the guard is fed commands as JSON and only its answer is read.
 */
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse as parseToml } from "smol-toml";
import { afterEach, describe, expect, it } from "vitest";
import { CodexBackend } from "../src/backend/codex.js";
import { CLAUDE_DANGER_GUARD_REASONS, writeDangerGuardScript } from "../src/backend/claude-danger-guard.js";
import { codexPreToolUseHash, withCodexDangerGuard } from "../src/backend/codex-danger-guard.js";

const dirs: string[] = [];
const envBackup = { ...process.env };
const tempDir = () => { const d = mkdtempSync(join(tmpdir(), "agend-m4271-")); dirs.push(d); return d; };
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  for (const key of ["AGEND_HOME", "CODEX_HOME"]) {
    if (envBackup[key] === undefined) delete process.env[key]; else process.env[key] = envBackup[key];
  }
});

const CMD = "'/usr/bin/node' '/tmp/x/danger-guard.js'";
const CONFIG = "/home/u/.agend/cx/abcd1234/config.toml";

describe("codexPreToolUseHash is Codex's own hash", () => {
  it("matches hooks/list currentHash (0.169.0 and 0.174.0)", () => {
    expect(codexPreToolUseHash("Bash", CMD)).toBe("sha256:5b2835b6beff02e0fdc440359db0f932ac94773e57b36f96a1faab2eed7e5ff0");
    // Spaces, a quote run, double quotes and non-ASCII serialise the same way in both.
    expect(codexPreToolUseHash("Bash", "'/opt/node 22/bin/node' '/home/é/it'\\''s \"y\"/danger-guard.js'"))
      .toBe("sha256:72ee1f34371ea8e8701eeed78e16af5401dfe87546beceaec7b5139d6746e9a2");
  });
  it("changes with the matcher, the command and the timeout", () => {
    const base = codexPreToolUseHash("Bash", CMD);
    expect(codexPreToolUseHash("*", CMD)).not.toBe(base);
    expect(codexPreToolUseHash("Bash", CMD + " ")).not.toBe(base);
    expect(codexPreToolUseHash("Bash", CMD, 11)).not.toBe(base);
  });
});

function appended(content: string) {
  const r = withCodexDangerGuard(content, CONFIG, CMD);
  if ("skipped" in r) throw new Error(r.skipped);
  return { text: r.content, parsed: parseToml(r.content) as any };
}

describe("withCodexDangerGuard", () => {
  it("adds one Bash group and trusts exactly that group", () => {
    const { text, parsed } = appended('model = "gpt-5.6"\n');
    expect(text.startsWith('model = "gpt-5.6"\n')).toBe(true);
    expect(parsed.model).toBe("gpt-5.6");
    expect(parsed.hooks.PreToolUse).toEqual([{ matcher: "Bash", hooks: [{ type: "command", command: CMD, timeout: 10 }] }]);
    expect(parsed.hooks.state).toEqual({ [`${CONFIG}:pre_tool_use:0:0`]: { trusted_hash: codexPreToolUseHash("Bash", CMD) } });
  });

  it("works on an empty config and one without a final newline", () => {
    expect(appended("").parsed.hooks.PreToolUse).toHaveLength(1);
    expect(appended("[tui]\nstatus_line = [\"model\"]").parsed.tui.status_line).toEqual(["model"]);
  });

  it("keeps the person's own hooks in place and takes the next group index", () => {
    const own = [
      "[[hooks.PreToolUse]]", 'matcher = "*"', "[[hooks.PreToolUse.hooks]]", 'type = "command"', 'command = "mine-1"', "",
      "[[hooks.PreToolUse]]", 'matcher = "Bash"', "[[hooks.PreToolUse.hooks]]", 'type = "command"', 'command = "mine-2"', "",
      "[hooks.state]", '"/home/u/.codex/config.toml:pre_tool_use:0:0" = { trusted_hash = "sha256:00" }', "",
      "[[hooks.PostToolUse]]", 'matcher = "*"', "[[hooks.PostToolUse.hooks]]", 'type = "command"', 'command = "after"', "",
    ].join("\n");
    const { parsed } = appended(own);
    expect(parsed.hooks.PreToolUse.map((g: any) => g.hooks[0].command)).toEqual(["mine-1", "mine-2", CMD]);
    expect(parsed.hooks.PostToolUse[0].hooks[0].command).toBe("after");
    // Only our key is new; the person's own record is copied as it was (their hooks are not trusted by AgEnD).
    expect(parsed.hooks.state).toEqual({
      "/home/u/.codex/config.toml:pre_tool_use:0:0": { trusted_hash: "sha256:00" },
      [`${CONFIG}:pre_tool_use:2:0`]: { trusted_hash: codexPreToolUseHash("Bash", CMD) },
    });
  });

  it("ends inside no other table: keys after it would be the person's", () => {
    const { parsed } = appended('[notice]\nhide_rate_limit_model_nudge = true\n');
    expect(parsed.notice).toEqual({ hide_rate_limit_model_nudge: true });
  });

  it.each([
    ["a config that does not parse", "model = \n", "config.toml does not parse"],
    ["an inline hooks table", "hooks = { }\n", "config.toml layout does not allow appending the hook"],
    ["hooks that is not a table", "hooks = 3\n", "hooks in config.toml is not a table"],
    ["an inline PreToolUse array", "[hooks]\nPreToolUse = []\n", "config.toml layout does not allow appending the hook"],
    ["a PreToolUse that is not a list", "[hooks]\nPreToolUse = 1\n", "hooks.PreToolUse in config.toml is not a list"],
    ["an existing record for our key", `[hooks.state.${JSON.stringify(`${CONFIG}:pre_tool_use:0:0`)}]\ntrusted_hash = "sha256:00"\n`,
      "config.toml layout does not allow appending the hook"],
    ["an inline state table", "[hooks]\nstate = { }\n", "config.toml layout does not allow appending the hook"],
    ["hooks turned off", "[features]\nhooks = false\n", "hooks are turned off in config.toml ([features] hooks = false)"],
    ["hooks turned off by the legacy key", "[features]\ncodex_hooks = false\n", "hooks are turned off in config.toml ([features] codex_hooks = false)"],
    ["hooks off, the legacy key on (hooks wins)", "[features]\nhooks = false\ncodex_hooks = true\n", "hooks are turned off in config.toml ([features] hooks = false)"],
  ])("leaves the guard out for %s", (_name, content, reason) => {
    expect(withCodexDangerGuard(content, CONFIG, CMD)).toEqual({ skipped: reason });
  });

  it("installs when hooks is on, whatever the legacy key says (hooks wins, as in Codex 0.174)", () => {
    expect(appended("[features]\nhooks = true\ncodex_hooks = false\n").parsed.hooks.PreToolUse).toHaveLength(1);
    expect(appended("[features]\ncodex_hooks = true\n").parsed.hooks.PreToolUse).toHaveLength(1);
  });

  it("never throws", () => {
    expect(() => withCodexDangerGuard(undefined as never, CONFIG, CMD)).not.toThrow();
    expect("skipped" in withCodexDangerGuard(undefined as never, CONFIG, CMD)).toBe(true);
  });
});

/** A shared `~/.codex` (CODEX_HOME) and an instance, then the production writeConfig. */
function launch(sharedConfig: string | null, hooksJson = '{"hooks":{}}\n') {
  process.env.AGEND_HOME = tempDir();
  const shared = join(tempDir(), "codex");
  mkdirSync(shared, { recursive: true });
  if (sharedConfig !== null) writeFileSync(join(shared, "config.toml"), sharedConfig);
  writeFileSync(join(shared, "hooks.json"), hooksJson);
  process.env.CODEX_HOME = shared;
  const instanceDir = tempDir();
  const backend = new CodexBackend(instanceDir);
  backend.writeConfig({ workingDirectory: instanceDir, instanceDir, instanceName: "probe", mcpServers: {} } as never);
  const home = (backend as any).isolatedCodexHome as string;
  return { shared, instanceDir, home, config: readFileSync(join(home, "config.toml"), "utf8") };
}

describe("CodexBackend.writeConfig installs the guard in the instance's CODEX_HOME only", () => {
  it("writes the script, the hook and its trust record, keyed by the resolved home", () => {
    const sharedConfig = 'model = "gpt-5.6"\n';
    const { shared, instanceDir, home, config } = launch(sharedConfig);
    const parsed = parseToml(config) as any;
    const command = parsed.hooks.PreToolUse.at(-1).hooks[0].command as string;
    expect(command).toBe(`'${process.execPath}' '${join(instanceDir, "danger-guard.js")}'`);
    expect(existsSync(join(instanceDir, "danger-guard.js"))).toBe(true);
    expect(parsed.hooks.state).toEqual({
      [`${join(realpathSync(home), "config.toml")}:pre_tool_use:0:0`]: { trusted_hash: codexPreToolUseHash("Bash", command) },
    });
    // The other launch edits are still there and outside the hook tables.
    expect(parsed.check_for_update_on_startup).toBe(false);
    expect(parsed.notice?.hide_rate_limit_model_nudge).toBe(true);
    // The person's ~/.codex is untouched.
    expect(readFileSync(join(shared, "config.toml"), "utf8")).toBe(sharedConfig);
    expect(readFileSync(join(shared, "hooks.json"), "utf8")).toBe('{"hooks":{}}\n');
  });

  it("names the hook by the real path when the home is reached through a link", () => {
    process.env.AGEND_HOME = tempDir();
    const real = tempDir(), link = join(tempDir(), "linked");
    symlinkSync(real, link);
    const shared = join(tempDir(), "codex");
    mkdirSync(shared);
    process.env.CODEX_HOME = shared;
    const instanceDir = tempDir();
    const backend = new CodexBackend(instanceDir);
    (backend as any).isolatedCodexHome = link;
    backend.writeConfig({ workingDirectory: instanceDir, instanceDir, instanceName: "probe", mcpServers: {} } as never);
    const parsed = parseToml(readFileSync(join(real, "config.toml"), "utf8")) as any;
    expect(Object.keys(parsed.hooks.state)).toEqual([`${join(realpathSync(real), "config.toml")}:pre_tool_use:0:0`]);
  });

  it("is rebuilt, not stacked, at every launch", () => {
    const { instanceDir } = launch("");
    const backend = new CodexBackend(instanceDir);
    backend.writeConfig({ workingDirectory: instanceDir, instanceDir, instanceName: "probe", mcpServers: {} } as never);
    const parsed = parseToml(readFileSync(join((backend as any).isolatedCodexHome, "config.toml"), "utf8")) as any;
    expect(parsed.hooks.PreToolUse).toHaveLength(1);
    expect(Object.keys(parsed.hooks.state)).toHaveLength(1);
  });

  it("follows the person's own PreToolUse groups", () => {
    const { config } = launch('[[hooks.PreToolUse]]\nmatcher = "*"\n[[hooks.PreToolUse.hooks]]\ntype = "command"\ncommand = "mine"\n');
    const parsed = parseToml(config) as any;
    expect(parsed.hooks.PreToolUse.map((g: any) => g.hooks[0].command)[0]).toBe("mine");
    expect(Object.keys(parsed.hooks.state)[0]).toMatch(/:pre_tool_use:1:0$/);
  });

  it("keeps a saved-off hooks feature, adds nothing and says why", () => {
    const sharedConfig = 'model = "gpt-5.6"\n\n[features]\nhooks = false\n';
    const { shared, instanceDir, config } = launch(sharedConfig);
    const parsed = parseToml(config) as any;
    expect(parsed.features.hooks).toBe(false);
    expect(parsed.hooks).toBeUndefined();
    expect(readFileSync(join(instanceDir, "danger-guard.log"), "utf8"))
      .toMatch(/^\S+ not installed: hooks are turned off in config\.toml \(\[features\] hooks = false\)\n$/);
    expect(readFileSync(join(shared, "config.toml"), "utf8")).toBe(sharedConfig);
  });

  it("leaves a nonempty hooks.json of the person's alone and still adds the guard in config.toml", () => {
    const own = '{"hooks":{"PreToolUse":[{"matcher":"Bash","hooks":[{"type":"command","command":"mine"}]}]}}\n';
    const { shared, home, instanceDir, config } = launch('model = "gpt-5.6"\n', own);
    expect(readFileSync(join(shared, "hooks.json"), "utf8")).toBe(own);
    expect(readFileSync(join(home, "hooks.json"), "utf8")).toBe(own);
    const parsed = parseToml(config) as any;
    // Codex numbers groups per source file, so the config.toml group is 0 whatever hooks.json holds.
    expect(parsed.hooks.PreToolUse).toHaveLength(1);
    expect(Object.keys(parsed.hooks.state)).toEqual([`${join(realpathSync(home), "config.toml")}:pre_tool_use:0:0`]);
    expect(parsed.hooks.PreToolUse[0].hooks[0].command).toContain(join(instanceDir, "danger-guard.js"));
  });

  it.skipIf(process.getuid?.() === 0 || process.platform === "win32")(
    "leaves the written config as it is when only the guard's read fails", () => {
    const { instanceDir, home } = launch('model = "gpt-5.6"\n\n[mcp_servers.third_party]\ncommand = "third-party"\n');
    const backend = new CodexBackend(instanceDir);
    (backend as any).isolatedCodexHome = home;
    const configPath = join(home, "config.toml");
    writeFileSync(configPath, 'model = "gpt-5.6"\n\n[mcp_servers.third_party]\ncommand = "third-party"\n');
    chmodSync(configPath, 0o000);
    try { (backend as any).installDangerGuard("linux"); } finally { chmodSync(configPath, 0o600); }
    expect(readFileSync(configPath, "utf8")).toBe('model = "gpt-5.6"\n\n[mcp_servers.third_party]\ncommand = "third-party"\n');
    expect(readFileSync(join(instanceDir, "danger-guard.log"), "utf8")).toMatch(/not installed: config\.toml could not be read \(EACCES/);
  });

  it("starts without the guard, and says why, when the config can't take it", () => {
    const { instanceDir, config } = launch('model = "gpt-5.6"\nhooks = { }\n');
    const parsed = parseToml(config) as any;
    expect(parsed.hooks).toEqual({});
    expect(parsed.model).toBe("gpt-5.6");
    expect(readFileSync(join(instanceDir, "danger-guard.log"), "utf8"))
      .toMatch(/^\S+ not installed: config\.toml layout does not allow appending the hook\n$/);
  });
});

describe("writeDangerGuardScript", () => {
  it("returns undefined, and does not throw, when the script can't be written", () => {
    expect(writeDangerGuardScript(join(tempDir(), "missing", "dir"))).toBeUndefined();
  });
  it("writes the script without an exec bit", () => {
    const dir = tempDir();
    expect(writeDangerGuardScript(dir, "/usr/bin/node", "linux")).toBe(`'/usr/bin/node' '${join(dir, "danger-guard.js")}'`);
    expect(statSync(join(dir, "danger-guard.js")).mode & 0o111).toBe(0);
  });
});

describe("the installed hook answers Codex's PreToolUse input", () => {
  // The shape real Codex 0.174 sends (captured by codex-trust-probe.sh), under approval_policy=never.
  const input = (command: string) => JSON.stringify({
    session_id: "s", transcript_path: null, cwd: "/tmp", hook_event_name: "PreToolUse", model: "rig-model",
    permission_mode: "bypassPermissions", tool_name: "Bash", tool_input: { command }, tool_use_id: "call_1",
  });
  const run = (dir: string, command: string) => {
    const r = spawnSync(process.execPath, [join(dir, "danger-guard.js")], { input: input(command), encoding: "utf8" });
    expect(r.status).toBe(0);
    return r.stdout.trim() ? JSON.parse(r.stdout) : null;
  };

  it("denies with the same texts as Claude, and allows the rest", () => {
    const dir = tempDir();
    writeDangerGuardScript(dir);
    for (const [command, rule] of [["cd $Q && ls", "cd-variable"], ["find . -name '*.tmp' -delete", "find-delete"]] as const) {
      expect(run(dir, command)).toEqual({ hookSpecificOutput: {
        hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: CLAUDE_DANGER_GUARD_REASONS[rule],
      } });
    }
    expect(run(dir, "cd /tmp && pwd")).toBeNull();
    expect(run(dir, 'cd "${Q:?}" && ls')).toBeNull();
    expect(run(dir, "cd $HOME")).toBeNull();
  });
});

describe("Windows", () => {
  it("leaves the guard out and says so (the trust key's path form there is not verified)", () => {
    process.env.AGEND_HOME = tempDir();
    const shared = join(tempDir(), "codex");
    mkdirSync(shared);
    process.env.CODEX_HOME = shared;
    const instanceDir = tempDir();
    const backend = new CodexBackend(instanceDir);
    backend.writeConfig({ workingDirectory: instanceDir, instanceDir, instanceName: "probe", mcpServers: {} } as never);
    const configPath = join((backend as any).isolatedCodexHome, "config.toml");
    writeFileSync(configPath, 'model = "m"\n');
    (backend as any).installDangerGuard("win32");
    expect(readFileSync(configPath, "utf8")).toBe('model = "m"\n');
    expect(readFileSync(join(instanceDir, "danger-guard.log"), "utf8")).toMatch(/not installed: not verified on Windows yet\n$/);
  });
});
