/**
 * M-4269 (fleet rule 00e0086b): AgEnD's PreToolUse guard for Claude Code instances. It denies `find … -delete` /
 * `-exec rm` and `cd` on a variable that may be empty, allows `${VAR:?}`, literal paths and an ordinary find, and never
 * breaks the agent (any failure allows and logs). Only decisions are tested here: no command is ever run.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, onTestFinished } from "vitest";
import { ClaudeCodeBackend } from "../src/backend/claude-code.js";
import { analyzeShellCommand, CLAUDE_DANGER_GUARD_REASONS, claudeDangerGuardScript, writeClaudeDangerGuard } from "../src/backend/claude-danger-guard.js";

let dir = "";
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "agend-m4269-")); });
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

const rule = (cmd: string) => analyzeShellCommand(cmd)?.rule ?? null;

describe("1. denied: find -delete / -exec rm", () => {
  it.each([
    "find . -type f -delete",
    "cd $Q; find . -type f -delete",
    "find /tmp/x -name '*.log' -delete",
    "find . -name x -exec rm -rf {} +",
    "find . -exec /bin/rm {} \\;",
    "find . -execdir rm -- {} \\;",
    "find . -ok rm {} \\;",
    "find . -exec unlink {} \\;",
    "sudo find / -delete",
    "sudo -u root find . -delete",
    "nice -n 10 find . -delete",
    "timeout 30 find . -delete",
    "env FOO=1 find . -delete",
    "/usr/bin/find . -delete",
    "busybox find . -delete",
    "ls && find . '-delete'",
    "echo start\nfind . -delete",
    "(find . -delete)",
    "{ find . -delete; }",
    "if true; then find . -delete; fi",
    "x=$(find . -delete)",
    "x=`find . -delete`",
    "bash -c 'find . -delete'",
    "sh -lc \"cd /tmp && find . -delete\"",
    "eval find . -delete",
    "FOO=1 find . -delete",
    "find . -delete 2>/dev/null",
    "find . -delete &>/dev/null",
    // Prism #4988: a real -delete beside an operand spelled like one.
    "find . -name '-delete' -delete",
    "find . -printf '-delete\\n' -delete",
    "find . -exec grep -q x {} \\; -delete",
    "find . -exec grep -q x {} + -delete",
    "find -L . -delete",
    "find -O3 . -delete",
    "find . -newermt 2024-01-01 -delete",
    "find . -fprintf out '%p' -delete",
  ])("%s", (cmd) => { expect(rule(cmd)).toBe("find-delete"); });
});

describe("2. denied: cd on a variable that may be empty", () => {
  it.each([
    "cd $Q",
    "cd \"$Q\"",
    "cd ${Q}",
    "cd \"${Q}\"",
    "cd $Q; ls",
    "cd $EMPTY && rm -rf ./build",
    "ls; cd \"$Q\"",
    "true && cd $Q",
    "cd $Q/sub",
    "cd \"$Q/sub\"",
    "cd $1",
    "cd \"$@\"",
    "cd ${Q:-}",
    "cd ${Q-}",
    "cd ${Q?}",
    "cd -- $Q",
    "cd -P \"$Q\"",
    "pushd $Q",
    "builtin cd $Q",
    "(cd $Q && make)",
    "bash -c 'cd $Q; ls'",
    "x=$(cd $Q && pwd)",
    "for d in a b; do cd $d; done",
    "cd $HOME/x",
    "cd \"$HOME/x\"",
    "cd \"$HOME\"/x",
    "cd $HOME$X",
    "cd $PWD/..",
    "cd $HOME_DIR",
    // Prism #4988: unset-only forms keep a set-but-empty value; a fallback that may itself be empty.
    "cd ${Q-/tmp}",
    "cd ${Q=/tmp}",
    "cd \"${Q-/tmp}\"",
    "cd ${Q:-$R}",
    "cd ${Q:-\"$R\"}",
    "cd ${Q:-''}",
    "cd ${Q:+/tmp}",
    // Fable #4988: a fallback of whitespace is not a path.
    "cd ${Q:- }",
    "cd ${Q:-\\ }",
    // Prism #4988: $! is empty before any background job.
    "cd $!",
    "cd ${!}",
    "cd \"$!\"",
  ])("%s", (cmd) => { expect(rule(cmd)).toBe("cd-variable"); });
});

describe("3. allowed", () => {
  it.each([
    "cd \"${Q:?}\"",
    "cd ${Q:?not set}",
    "cd \"${1:?}\"",
    "cd ${Q:-/tmp/work}",
    "cd /tmp/work",
    "cd ~/project",
    "cd ..",
    "cd -",
    "cd",
    "cd '$Q'",
    "cd \\$Q",
    "cd /tmp/$Q",
    "cd \"$(git rev-parse --show-toplevel)\"",
    "cd \"$(mktemp -d)\" && ls",
    "find . -name '*.ts'",
    "find . -type f -newer x -print",
    "find . -exec grep -l foo {} +",
    "find . -exec echo rm {} \\;",
    "grep -r -- -delete src",
    "echo \"find . -delete\"",
    "echo 'cd $Q'",
    "git commit -m \"never run find -delete or cd $Q\"",
    "rm -rf ./build",
    "ls -la # find . -delete",
    "cat > notes.md <<'EOF'\nfind . -delete\ncd $Q\nEOF\necho done",
    "cat <<-EOF > x\n\tcd $Q\n\tEOF",
    "npm test 2>&1 | tail -5",
    "echo $((1+2)) && ls",
    "cd /repo && npm ci",
    // Prism #4988: operands spelled like a deletion action are not actions.
    "find . -name '-delete' -print",
    "find . -name -delete",
    "find . -printf '-delete\\n'",
    "find . -path ./-delete -prune -o -print",
    "find . -exec grep -- -delete {} +",
    "find . -exec grep -- -delete {} \\;",
    "find . -regex '.*-delete' -type f",
    "find . -fprintf out -delete",
    "cd ${Q:=/tmp}",
    // Leader 12-09: the bare $HOME / $PWD forms have no harm path.
    "cd $HOME",
    "cd \"$HOME\"",
    "cd ${HOME}",
    "cd $PWD",
    "cd \"$PWD\" && ls",
    "cd \"${Q:-/tmp/work}\"",
  ])("%s", (cmd) => { expect(rule(cmd)).toBeNull(); });

  it("anything that isn't a string, and absurd nesting, is allowed", () => {
    for (const v of [undefined, null, 3, {}, ["cd $Q"]]) expect(analyzeShellCommand(v)).toBeNull();
    expect(analyzeShellCommand("cd $Q", 9)).toEqual({ rule: "too-deep" });
    // Nesting past the limit is reported (the hook allows it and logs), but a find delete found earlier still wins.
    const deep = (inner: string) => Array.from({ length: 10 }).reduce<string>(acc => `bash -c ${JSON.stringify(acc)}`, inner);
    expect(rule(deep("ls"))).toBe("too-deep");
    expect(rule(`find . -delete; ${deep("ls")}`)).toBe("find-delete");
  });

  it("odd or unterminated input never throws", () => {
    for (const s of ["'", "\"", "$(", "${", "`", "<<", "cd \"$Q", "find . -delete '", "$'\\", "\\", "cd $(", "x<<EOF", "a > ", "&>"])
      expect(() => analyzeShellCommand(s)).not.toThrow();
  });
});

describe("4. the hook program", () => {
  const install = () => {
    const hooks = writeClaudeDangerGuard(dir, process.execPath, "linux");
    expect(hooks).toBeDefined();
    return { hooks: hooks!, script: join(dir, "danger-guard.js"), log: join(dir, "danger-guard.log") };
  };
  const run = (script: string, input: string) => spawnSync(process.execPath, [script], { input, encoding: "utf8", timeout: 20_000 });

  it("the generated script decides like the module (required in-process)", () => {
    const { script } = install();
    const mod = createRequire(import.meta.url)(script) as { analyzeShellCommand: typeof analyzeShellCommand };
    for (const cmd of ["cd $Q; find . -type f -delete", "cd \"${Q:?}\"", "find . -exec rm {} +", "cd $EMPTY && ls", "find . -name x"])
      expect(mod.analyzeShellCommand(cmd, 0), cmd).toEqual(analyzeShellCommand(cmd));
  });

  it("a dangerous Bash call gets a deny with AgEnD's reason; the log names the rule, never the command", () => {
    const { script, log } = install();
    const r = run(script, JSON.stringify({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "cd $Q; find . -type f -delete" } }));
    expect(r.status).toBe(0);
    expect(JSON.parse(r.stdout)).toEqual({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny",
      permissionDecisionReason: CLAUDE_DANGER_GUARD_REASONS["find-delete"] } });
    const text = readFileSync(log, "utf8");
    expect(text).toMatch(/deny: find-delete/);
    expect(text).not.toContain("find . -type f");
  });

  it("a safe command, another tool, bad JSON or a missing command: exit 0 with no decision", () => {
    const { script, log } = install();
    for (const input of [
      JSON.stringify({ tool_name: "Bash", tool_input: { command: "cd \"${Q:?}\" && ls" } }),
      JSON.stringify({ tool_name: "Write", tool_input: { file_path: "x", content: "find . -delete" } }),
      "not json", "", JSON.stringify({ tool_name: "Bash", tool_input: {} }), "null",
    ]) {
      const r = run(script, input);
      expect(r.status, input).toBe(0);
      expect(r.stdout, input).toBe("");
    }
    expect(readFileSync(log, "utf8")).toMatch(/allow: unreadable hook input[\s\S]*allow: Bash input without a command/);
  });

  it("nesting past the scan depth: no decision, and the log says it wasn't scanned", () => {
    const { script, log } = install();
    const command = Array.from({ length: 10 }).reduce<string>(acc => `bash -c ${JSON.stringify(acc)}`, "ls");
    const r = run(script, JSON.stringify({ tool_name: "Bash", tool_input: { command } }));
    expect(r.status).toBe(0);
    expect(r.stdout).toBe("");
    expect(readFileSync(log, "utf8")).toMatch(/allow: nested more than 8 levels deep, not scanned/);
  });

  it("a crash inside the analyser allows and logs it", () => {
    const { script, log } = install();
    // Plant a broken analyser in a copy of the script: the hook must still exit 0 without a decision.
    const broken = join(dir, "broken.js");
    writeFileSync(broken, readFileSync(script, "utf8").replace(/^const analyzeShellCommand = [\s\S]*?;\nconst REASONS/m,
      "const analyzeShellCommand = () => { throw new Error('boom'); };\nconst REASONS"));
    const r = run(broken, JSON.stringify({ tool_name: "Bash", tool_input: { command: "find . -delete" } }));
    expect(r.status).toBe(0);
    expect(r.stdout).toBe("");
    expect(readFileSync(log, "utf8")).toMatch(/allow: guard error boom \(command length 14\)/);
  });

  it("the log is capped: past 256 KiB it rolls over to .1", () => {
    const { script, log } = install();
    writeFileSync(log, "x".repeat(256 * 1024 + 1));
    run(script, JSON.stringify({ tool_name: "Bash", tool_input: { command: "find . -delete" } }));
    expect(existsSync(log + ".1")).toBe(true);
    expect(readFileSync(log, "utf8")).toMatch(/^\S+ deny: find-delete\n$/);
  });

  it("the hook entry runs node on the script, quoted for the platform", () => {
    const { hooks } = install();
    expect(hooks).toEqual({ PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command",
      command: `'${process.execPath}' '${join(dir, "danger-guard.js")}'`, timeout: 10 }] }] });
    const win = writeClaudeDangerGuard(dir, "C:\\Program Files\\nodejs\\node.exe", "win32") as { PreToolUse: { hooks: { command: string }[] }[] };
    expect(win.PreToolUse[0]!.hooks[0]!.command).toBe(`"C:\\Program Files\\nodejs\\node.exe" "${join(dir, "danger-guard.js")}"`);
  });

  it("generated from tsx (esbuild keepNames adds __name calls), the script still decides", () => {
    // The rig walk found this: without the shim every call crashed into "allow".
    const gen = spawnSync(join(process.cwd(), "node_modules", ".bin", "tsx"), ["-e",
      "import { writeClaudeDangerGuard } from './src/backend/claude-danger-guard.ts'; writeClaudeDangerGuard(process.argv[1]);", dir],
      { encoding: "utf8", timeout: 60_000 });
    expect(gen.status, gen.stderr).toBe(0);
    const script = join(dir, "danger-guard.js");
    const r = run(script, JSON.stringify({ tool_name: "Bash", tool_input: { command: "cd $EMPTY && ls" } }));
    expect(JSON.parse(r.stdout).hookSpecificOutput.permissionDecisionReason).toBe(CLAUDE_DANGER_GUARD_REASONS["cd-variable"]);
    expect(existsSync(join(dir, "danger-guard.log")) ? readFileSync(join(dir, "danger-guard.log"), "utf8") : "").not.toMatch(/guard error/);
  }, 90_000);

  it("the script is written whole: no temp file is left behind", () => {
    install();
    expect(readdirSync(dir).filter(f => f.endsWith(".tmp"))).toEqual([]);
  });

  it("an unwritable instance dir: no hook entry, no throw", () => {
    expect(writeClaudeDangerGuard(join(dir, "missing", "deeper"))).toBeUndefined();
  });

  it("the script is self-contained: it runs with no module resolution beside it", () => {
    expect(claudeDangerGuardScript("/x.log")).not.toMatch(/require\((?!'fs'\))/);
  });
});

describe("5. writeConfig puts the hook in the instance's own --settings file only", () => {
  it("claude-settings.json carries hooks.PreToolUse next to statusLine", () => {
    const saved = { cfg: process.env.CLAUDE_CONFIG_DIR, key: process.env.ANTHROPIC_API_KEY };
    process.env.CLAUDE_CONFIG_DIR = join(dir, "claude-config"); delete process.env.ANTHROPIC_API_KEY;
    onTestFinished(() => {
      if (saved.cfg === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = saved.cfg;
      if (saved.key !== undefined) process.env.ANTHROPIC_API_KEY = saved.key;
    });
    new ClaudeCodeBackend(dir).writeConfig({ workingDirectory: dir, instanceDir: dir, instanceName: "w", mcpServers: {} } as never);
    const settings = JSON.parse(readFileSync(join(dir, "claude-settings.json"), "utf8")) as Record<string, unknown>;
    expect(settings.statusLine).toBeDefined();
    expect(settings.hooks).toEqual({ PreToolUse: [{ matcher: "Bash", hooks: [expect.objectContaining({ type: "command", timeout: 10 })] }] });
    expect(existsSync(join(dir, "danger-guard.js"))).toBe(true);
    expect(statSync(join(dir, "danger-guard.js")).mode & 0o111).toBe(0);
    expect(settings).not.toHaveProperty("disableAllHooks");
  });
});
