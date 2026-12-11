/**
 * M-4433 (user rule 12-12): AgEnD's PreToolUse guard also refuses a delete whose target depends on a `cd` in the same
 * command — rm/rmdir/unlink after a cd or pushd, or `rmdir .` — before Claude's own "Dangerous rmdir operation on '.'"
 * prompt can hold an agent (live: a subagent waited 13 minutes). The hook runs for subagents too, so the reason reaches the
 * agent that wrote the command.
 */
import { describe, expect, it } from "vitest";
import { analyzeShellCommand, CLAUDE_DANGER_GUARD_REASONS, claudeDangerGuardScript } from "../src/backend/claude-danger-guard.js";

const rule = (cmd: string) => analyzeShellCommand(cmd)?.rule ?? null;
const LIVE = "cd /home/user/.agend/workspaces/fleet-reviewer/reports/m4430 && rm -f .fm-diff.txt .oh-diff.txt && "
  + "(rmdir . 2>/dev/null && echo \"removed empty dir\" || echo \"dir kept (not empty or pre-existing)\"); ls -la "
  + "/home/user/.agend/workspaces/fleet-reviewer/reports/ 2>/dev/null | head -5; cd /home/user/.agend/workspaces/fleet-reviewer/wt-m4430 && git status --short | head -5";

describe("denied: a delete that depends on a cd in the same command", () => {
  it.each([
    LIVE,
    "cd /tmp/x && rm -f a.txt",
    "cd /tmp/x; rm -rf build",
    "cd /tmp/x || exit 1; rm notes",
    "pushd /tmp/x && rmdir sub",
    "cd /tmp/x && unlink y",
    "cd /tmp/x && sudo rm -rf y",
    "cd /tmp/x && /bin/rm y",
    "rmdir .",
    "rmdir ./",
    "rmdir -p .",
    "(rmdir . 2>/dev/null && echo ok)",
    "bash -c 'cd /tmp/x && rm -f y'",
    "eval 'cd /tmp/x; rm y'",
  ])("%s", (cmd) => { expect(rule(cmd)).toBe("cd-delete"); });
});

describe("allowed: no cd before the delete, or no delete", () => {
  it.each([
    "rm -rf ./build",
    "rm -f /tmp/x/a.txt && rmdir /tmp/x",
    "rmdir ./empty-dir",
    "rm -f a; cd /tmp",
    "cd /repo && npm ci",
    "cd /repo && git rm --cached file",
    "cd /repo && echo rm",
    "echo 'cd x && rm y'",
    "git commit -m \"cd x && rm y\"",
  ])("%s", (cmd) => { expect(rule(cmd)).toBeNull(); });
});

describe("which reason wins", () => {
  it("find -delete stays first; an unguarded cd keeps its own reason (how to guard it)", () => {
    expect(rule("cd /x && rm y && find . -delete")).toBe("find-delete");
    expect(rule("cd $Q && rm y")).toBe("cd-variable");
    expect(rule("cd $Q && ls")).toBe("cd-variable");
  });
  it("the hook carries the cd-delete reason, which says the person did not decline it and what to do instead", () => {
    const reason = CLAUDE_DANGER_GUARD_REASONS["cd-delete"];
    expect(reason).toMatch(/^AgEnD's safety guard denied this command/);
    expect(reason).toContain("The person did not decline it, and it did not run.");
    expect(reason).toContain("literal paths");
    expect(claudeDangerGuardScript("/tmp/log")).toContain(JSON.stringify(reason).slice(1, -1));
  });
});
