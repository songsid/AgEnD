/**
 * M-4112 (follow-up to M-4111, Fable's #4759 note): an agent that asks before acting (skipPermissions: false) was always
 * launched with `--permission-mode default`, which overrides a `permissions.defaultMode` the person set in their own Claude
 * settings. A manual-family mode there (default / manual, acceptEdits, plan) is now kept. Only no mode, or anything else
 * (auto, dontAsk, bypassPermissions, an unknown value), gets `default`.
 * Precedence and file set as the real Claude Code 2.1.335 showed them (scripts/manual/claude-version-audit/
 * settings-default-mode.sh): <cwd>/.claude/settings.local.json over <cwd>/.claude/settings.json over the config dir's
 * settings.json; a parent folder's .claude is not read.
 * A user-level mode also brings up the auto-mode nudge with its own No row: "No, keep plan mode", "No, keep accept edits".
 * AgEnD answered only "No, keep manual mode" and held the others for a person. All three are now answered No, which
 * keeps the launched mode (the rig showed --permission-mode default + user plan → No → manual mode).
 * Fixtures: real 2.1.335 captures at 120×36 from that script, rig paths rewritten to /scratch/rig-m4112.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ClaudeCodeBackend, claudeAutoModeNudgeState, claudeLaunchPermissionMode } from "../src/backend/claude-code.js";

let root = "", configDir = "", cwd = "";
const savedConfigDir = process.env.CLAUDE_CONFIG_DIR;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "agend-m4112-"));
  configDir = join(root, "config"); cwd = join(root, "repo", "sub");
  mkdirSync(configDir, { recursive: true }); mkdirSync(join(cwd, ".claude"), { recursive: true }); mkdirSync(join(root, "repo", ".claude"), { recursive: true });
  process.env.CLAUDE_CONFIG_DIR = configDir;
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  if (savedConfigDir === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = savedConfigDir;
});
const mode = (m: unknown) => JSON.stringify({ theme: "dark", permissions: { allow: ["Skill"], defaultMode: m } });
const files = {
  user: () => join(configDir, "settings.json"),
  project: () => join(cwd, ".claude", "settings.json"),
  local: () => join(cwd, ".claude", "settings.local.json"),
  parent: () => join(root, "repo", ".claude", "settings.json"),
};
const write = (spec: Partial<Record<keyof typeof files, string>>) => { for (const [k, v] of Object.entries(spec)) writeFileSync(files[k as keyof typeof files](), v); };
const resolveMode = () => claudeLaunchPermissionMode(configDir, cwd);

describe("1. the launch mode from the person's Claude settings", () => {
  it("no settings, or none setting defaultMode → default", () => {
    expect(resolveMode()).toBe("default");
    write({ user: JSON.stringify({ theme: "dark" }), project: JSON.stringify({ permissions: { allow: ["Skill", "ToolSearch"] } }) });
    expect(resolveMode()).toBe("default");
  });

  it.each([["default", "default"], ["manual", "default"], ["acceptEdits", "acceptEdits"], ["plan", "plan"]])("a manual-family %s in any one file → %s", (m, want) => {
    for (const where of ["user", "project", "local"] as const) {
      for (const f of Object.values(files)) rmSync(f(), { force: true });
      write({ [where]: mode(m) });
      expect(resolveMode(), where).toBe(want);
    }
  });

  it.each(["auto", "dontAsk", "bypassPermissions", "Plan", "", 3, null, ["plan"]])("anything else (%j) → default", (m) => {
    write({ project: mode(m) });
    expect(resolveMode()).toBe("default");
  });

  it("precedence: local over project over user; the first file that sets defaultMode decides, even auto", () => {
    write({ user: mode("plan"), project: mode("acceptEdits") });
    expect(resolveMode()).toBe("acceptEdits");
    write({ local: mode("plan") });
    expect(resolveMode()).toBe("plan");
    write({ local: mode("auto") });
    expect(resolveMode()).toBe("default");
    // A higher file without defaultMode (or a defaultMode-less permissions block) does not decide.
    write({ local: JSON.stringify({ permissions: { allow: ["Bash"] } }) });
    expect(resolveMode()).toBe("acceptEdits");
  });

  it("a parent folder's .claude is not read (2.1.335 reads the working directory's only)", () => {
    write({ parent: mode("plan") });
    expect(resolveMode()).toBe("default");
  });

  it("a broken, non-object or oversized file sets nothing and does not throw", () => {
    write({ user: mode("plan"), local: "{ not json", project: "[]" });
    expect(resolveMode()).toBe("plan");
    write({ project: "null" });
    expect(resolveMode()).toBe("plan");
    write({ project: JSON.stringify({ permissions: { defaultMode: "acceptEdits" }, pad: "x".repeat(1_048_600) }) });
    expect(resolveMode()).toBe("plan");
    // A folder where a file is expected: unreadable, so it sets nothing.
    rmSync(files.local()); mkdirSync(files.local());
    expect(resolveMode()).toBe("plan");
  });
});

describe("2. the launch command", () => {
  const cfg = (extra: Record<string, unknown>) => ({ instanceName: "t", workingDirectory: cwd, mcpServers: {}, instructions: undefined, ...extra }) as any;
  const build = (extra: Record<string, unknown>) => new ClaudeCodeBackend(join(root, "inst")).buildCommand(cfg(extra));

  it("skipPermissions: false launches in the settings' manual-family mode, once", () => {
    write({ project: mode("plan") });
    let command = build({ skipPermissions: false });
    expect(command).toMatch(/ --permission-mode plan(?: |$)/);
    expect(command.match(/--permission-mode/g)).toHaveLength(1);
    expect(command).not.toContain("--dangerously-skip-permissions");
    write({ project: mode("auto"), user: mode("acceptEdits") });
    expect(build({ skipPermissions: false })).toMatch(/ --permission-mode default(?: |$)/);
    rmSync(files.project());
    command = build({ skipPermissions: false });
    expect(command).toMatch(/ --permission-mode acceptEdits(?: |$)/);
  });

  it("the user settings come from the agent's own config dir (CLAUDE_CONFIG_DIR here)", () => {
    write({ user: mode("plan") });
    expect(build({ skipPermissions: false })).toMatch(/ --permission-mode plan(?: |$)/);
    process.env.CLAUDE_CONFIG_DIR = join(root, "elsewhere");
    expect(build({ skipPermissions: false })).toMatch(/ --permission-mode default(?: |$)/);
  });

  it("an agent on a named credential profile reads its profile's settings, not the fleet's config dir", () => {
    const savedHome = process.env.AGEND_HOME;
    process.env.AGEND_HOME = join(root, "agend");
    try {
      const profileDir = join(root, "agend", "credential-profiles", "claude-code", "spare");
      mkdirSync(profileDir, { recursive: true });
      writeFileSync(join(profileDir, "settings.json"), mode("plan"));
      write({ user: mode("acceptEdits") });   // the fleet's own CLAUDE_CONFIG_DIR: not this agent's
      expect(build({ skipPermissions: false, backendOptions: { credential_profile: "spare" } })).toMatch(/ --permission-mode plan(?: |$)/);
      expect(build({ skipPermissions: false })).toMatch(/ --permission-mode acceptEdits(?: |$)/);
    } finally { if (savedHome === undefined) delete process.env.AGEND_HOME; else process.env.AGEND_HOME = savedHome; }
  });

  it("skipPermissions unset or true is unchanged: bypass, no --permission-mode, whatever the settings say", () => {
    write({ project: mode("plan") });
    for (const extra of [{}, { skipPermissions: true }]) {
      const command = build(extra);
      expect(command).toContain("--dangerously-skip-permissions");
      expect(command).not.toContain("--permission-mode");
    }
  });
});

describe("3. the auto-mode nudge's No row names the user-settings mode", () => {
  const pane = (name: string) => readFileSync(join(__dirname, "fixtures", `claude-2.1.335-auto-nudge-${name}.pane.txt`), "utf8");
  const backend = new ClaudeCodeBackend("/tmp/agend-test-cc4112-nonexistent");
  type Entry = { pattern: RegExp; isActive?: (p: string) => boolean; keys: string[]; holdOnly?: boolean; description: string };
  const first = (table: Entry[], p: string) => table.find(d => { d.pattern.lastIndex = 0; return d.isActive ? d.isActive(p) : d.pattern.test(p); }) ?? null;
  const tables = () => [backend.getStartupDialogs() as Entry[], backend.getRuntimeDialogs!() as Entry[]];
  const down = (p: string) => p.replace("  ❯ Yes, set auto mode", "    Yes, set auto mode").replace(/\n    (No, keep [a-z ]+)\n/, "\n  ❯ $1\n");

  it.each([["plan", "No, keep plan mode"], ["accept-edits", "No, keep accept edits"]])("%s: Down from Yes, Enter on No", (name, row) => {
    const p = pane(name), d = down(p);
    expect(p).toContain(`    ${row}\n`);
    expect(d).toContain(`  ❯ ${row}\n`);
    expect(claudeAutoModeNudgeState(p)).toEqual({ active: true, cursor: "yes" });
    expect(claudeAutoModeNudgeState(d)).toEqual({ active: true, cursor: "no" });
    for (const table of tables()) {
      expect(first(table, p)).toMatchObject({ keys: ["Down"] });
      expect(first(table, d)).toMatchObject({ keys: ["Enter"], description: expect.stringContaining("confirm 'No, keep <mode>'") });
    }
  });

  it("a No row for any other mode is held for a person, never answered", () => {
    for (const other of ["No, keep auto mode", "No, keep bypass permissions", "No, keep plan", "No, keep plan mode now"]) {
      const p = pane("plan").replace("No, keep plan mode", other), d = down(p);
      expect(p).toContain(other);
      for (const table of tables()) for (const screen of [p, d]) expect(first(table, screen), other).toMatchObject({ keys: [], holdOnly: true });
    }
  });

  it("M-5959: 2.1.358's bypassPermissions nudge ('Yes, use auto mode next time too' / 'No, keep bypass and don't ask again') stays holdOnly", () => {
    const p = pane("plan")
      .replace("Yes, set auto mode as my default permission mode", "Yes, use auto mode next time too")
      .replace("No, keep plan mode", "No, keep bypass and don't ask again");
    const d = p
      .replace("  ❯ Yes, use auto mode next time too", "    Yes, use auto mode next time too")
      .replace("    No, keep bypass and don't ask again", "  ❯ No, keep bypass and don't ask again");
    expect(p).toContain("  ❯ Yes, use auto mode next time too\n");
    expect(p).toContain("    No, keep bypass and don't ask again\n");
    expect(d).toContain("  ❯ No, keep bypass and don't ask again\n");
    for (const screen of [p, d]) {
      expect(claudeAutoModeNudgeState(screen).active).toBe(false);
      for (const table of tables()) expect(first(table, screen)).toMatchObject({ keys: [], holdOnly: true });
    }
  });
});
