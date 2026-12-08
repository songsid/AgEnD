/**
 * M-4263 (Claude Code 2.1.339 audit). Real panes from the audit rig (scripts/manual/claude-version-audit, OLD=337 NEW=339).
 *
 * 1. The permission prompts put their two hints the other way round: 2.1.337 "Esc to cancel · Tab to amend", 2.1.339
 *    "Tab to amend · Esc to cancel". The Bash permission prompt (claudeBashPermissionActive) and the MCP tool card
 *    (claudeMcpToolPrompt) read only the old order: on 2.1.339 AgEnD saw neither, and the MCP card at 44 and 60 columns
 *    fell through to the dangerous-command reader. Both orders are read now. The dangerous-command reader takes any
 *    row with "Esc to cancel", so it read both all along.
 * 2. "Changed permission prompts and questions to wait while you have an unsent message". While the composer holds
 *    text, the prompt shows no cursor and its footer is "Send or clear your message to answer · ctrl+s to stash", and
 *    keys go to the composer: Enter sends the message (2.1.337 took that Enter as Yes and lost the message). The
 *    waiting shape is not read as a dialog: AgEnD's own delivery ends with that Enter, and once the message is sent
 *    the prompt is back with its cursor and read as before (unsent-prompt.sh: 170-177).
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ClaudeCodeBackend, claudeBashPermissionActive, claudeDangerousCommandPromptState, claudeMcpToolPrompt } from "../src/backend/claude-code.js";

const pane = (v: string, name: string) => readFileSync(new URL(`./fixtures/claude-2.1.${v}-${name}.pane.txt`, import.meta.url), "utf8");
const backend = new ClaudeCodeBackend("/tmp/agend-claude-2.1.339-fixture");
const runtime = (p: string) => backend.getRuntimeDialogs().filter(d => (d.isActive ? d.isActive(p) : d.pattern.test(p))).map(d => d.description);
const lastRow = (p: string) => p.split("\n").filter(r => r.trim() !== "").at(-1)!.trim();

describe("M-4263: the permission prompts' hints in either order", () => {
  it("the captures: 2.1.337 ends with 'Esc to cancel · Tab to amend', 2.1.339 with 'Tab to amend · Esc to cancel'", () => {
    expect(lastRow(pane("337", "bash-permission-prompt"))).toBe("Esc to cancel · Tab to amend");
    expect(lastRow(pane("339", "bash-permission-prompt"))).toBe("Tab to amend · Esc to cancel");
    expect(lastRow(pane("339", "mcp-tool-prompt-160"))).toBe("Tab to amend · Esc to cancel");
  });

  for (const v of ["337", "339"]) {
    it(`2.1.${v}: the Bash permission prompt is held for a person, at its first row and after Down past the end`, () => {
      for (const name of ["bash-permission-prompt", "bash-permission-down-past-end"]) {
        expect(claudeBashPermissionActive(pane(v, name)), name).toBe(true);
        expect(runtime(pane(v, name)), name).toEqual([expect.stringContaining("Claude Bash permission")]);
      }
    });
  }

  it("2.1.339: the MCP tool card is read at 160 and 44 columns, on its first row and after Down (not as a dangerous-command menu)", () => {
    for (const name of ["mcp-tool-prompt-160", "mcp-tool-prompt-160-down", "mcp-tool-prompt-44", "mcp-tool-prompt-44-down"]) {
      const p = pane("339", name);
      expect(claudeMcpToolPrompt(p), name).not.toBeNull();
      expect(runtime(p), name).toEqual([expect.stringContaining("Claude MCP tool permission")]);
    }
    expect(claudeMcpToolPrompt(pane("339", "mcp-tool-prompt-160"))!.tool).toContain("claude-artifacts");
  });

  it("only those two hints are taken: a footer that names another key, or adds words before them, is not", () => {
    const p = pane("339", "bash-permission-prompt");
    for (const footer of ["Tab to amend · Esc to go back", "Enter to amend · Esc to cancel", "Press Tab to amend · Esc to cancel"]) {
      expect(claudeBashPermissionActive(p.replace("Tab to amend · Esc to cancel", footer)), footer).toBe(false);
    }
    expect(claudeBashPermissionActive(p.replace("Tab to amend · Esc to cancel", "Tab to amend · Esc to cancel · ctrl+x ctrl+k twice to stop background agents"))).toBe(true);
  });
});

describe("M-4263: 2.1.339's prompts wait while the composer holds an unsent message", () => {
  // A message row starts with ❯ and a space; the composer's is a no-break space.
  it("text typed before the Bash permission prompt came: no cursor, the waiting footer, the text in the composer; not read as a dialog", () => {
    const p = pane("339", "perm-unsent-waiting");
    expect(p).toContain("Send or clear your message to answer · ctrl+s to stash");
    expect(p).toMatch(/❯[ \u00a0]typed meanwhile MARKU/);
    expect(p).not.toMatch(/❯ 1\. Yes/);
    expect(claudeBashPermissionActive(p)).toBe(false);
    expect(runtime(p)).toEqual([]);
  });

  it("Enter sends that message (it shows above the prompt), and the prompt is back with its cursor: held for a person again", () => {
    const p = pane("339", "perm-unsent-enter");
    expect(p).toMatch(/❯[ \u00a0]typed meanwhile MARKU/);
    expect(p).toMatch(/❯ 1\. Yes/);
    expect(runtime(p)).toEqual([expect.stringContaining("Claude Bash permission")]);
  });

  it("a message delivered while the prompt is up goes to the composer, and its Enter sends it — 2.1.337 took that Enter as Yes", () => {
    const waiting = pane("339", "perm-then-paste");
    expect(waiting).toMatch(/❯[ \u00a0]delivered while asking MARKD/);
    expect(runtime(waiting)).toEqual([]);
    const sent = pane("339", "perm-then-paste-enter");
    expect(sent).toMatch(/❯[ \u00a0]delivered while asking MARKD/);
    expect(runtime(sent)).toEqual([expect.stringContaining("Claude Bash permission")]);
  });

  it("the dangerous-command prompt waits the same way; AgEnD's Down+Enter then sends the message, and the prompt comes back to be declined", () => {
    const waiting = pane("339", "danger-then-paste");
    expect(waiting).toContain("Send or clear your message to answer · ctrl+s to stash");
    expect(claudeDangerousCommandPromptState(waiting).active).toBe(false);
    const back = pane("339", "danger-then-paste-down-enter");
    expect(back).toMatch(/❯[ \u00a0]delivered while the rm prompt is up MARKC/);
    expect(claudeDangerousCommandPromptState(back)).toEqual({ active: true, cursor: "yes" });
    expect(runtime(back)).toEqual(["Claude dangerous-command prompt — select No"]);
  });
});
