/**
 * M-4130: a subagent's dangerous command was held for a person instead of declined. Claude Code (2.1.333–2.1.335) titles a
 * command that isn't the main agent's "Bash command · from the <name> agent", and the #4745 proof that a Yes/No menu is a
 * shell command's card accepted only a bare "Bash command" first row: the menu read as unproven, the hold-only entry raised
 * Needs you, and that entry had no card, so the person saw only "Open chat".
 *
 * The live frame is web-claude's pane at 2026-12-03 ~15:59Z (2.1.335), rendered from its log tail. Kept as it was, except:
 * the transcript above the card is left out, the command's three rows (local paths) are one neutral row, and one cell of
 * the footer ("Esc to c ncel") is restored, painted by a frame before the tail began.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ClaudeCodeBackend, CLAUDE_DANGEROUS_COMMAND_BLOCKED_NOTICE, claudeBashPermissionActive, claudeDangerousCommandPromptState, claudeShellCommandCardProven } from "../src/backend/claude-code.js";
import { selectionCard, SHELL_TITLE } from "../src/selection-card.js";

const fx = (name: string) => readFileSync(new URL(`./fixtures/${name}.pane.txt`, import.meta.url), "utf8");
const LIVE = fx("claude-2.1.335-subagent-danger-live");
const backend = new ClaudeCodeBackend("/tmp/agend-test-m4130-nonexistent");
const dialogs = () => backend.getRuntimeDialogs!();
const hit = (pane: string) => dialogs().find(d => { d.pattern.lastIndex = 0; return d.isActive ? d.isActive(pane) : d.pattern.test(pane); });
/** M-4433: the hold that describes a danger prompt once AgEnD's one Esc has been sent (what Needs you shows if it stays). */
const hold = (pane: string) => dialogs().find(d => { d.pattern.lastIndex = 0; return !!d.holdOnly && (d.isActive ? d.isActive(pane) : d.pattern.test(pane)); });
const TITLE = " Bash command · from the general-purpose agent";
const onNo = (pane: string) => pane.replace(" ❯ 1. Yes", "   1. Yes").replace("   2. No", " ❯ 2. No");
const titled = (title: string) => LIVE.replace(TITLE, title);

describe("M-4130: a subagent's dangerous command is declined like the main agent's", () => {
  it("the live frame (cursor on Yes): Down → No (Enter on a later poll that sees No, with the blocked notice); never held", () => {
    expect(LIVE).toContain(TITLE);
    expect(claudeDangerousCommandPromptState(LIVE)).toEqual({ active: true, cursor: "yes" });
    expect(claudeShellCommandCardProven(LIVE)).toBe(true);
    const d = hit(LIVE)!;
    expect(d).toMatchObject({ interactionKind: "dangerous_command", keys: ["Down"], description: "Claude dangerous-command prompt — select No" });
    expect(d.holdOnly).toBeFalsy();
    expect(d.postDismissNotice).toBeUndefined();                     // Prism #5165 P1: nothing is refused until the Enter
    expect(hit(onNo(LIVE))!.postDismissNotice?.text).toBe(CLAUDE_DANGEROUS_COMMAND_BLOCKED_NOTICE);
    for (const other of dialogs().filter(x => x.holdOnly && x.interactionKind === "dangerous_command")) expect(other.isActive!(LIVE)).toBe(false);
  });

  it("the live frame with the cursor on No: Enter confirms No", () => {
    expect(hit(onNo(LIVE))).toMatchObject({ keys: ["Enter"], description: "Claude dangerous-command prompt — confirm No" });
  });

  it.each([
    " Bash command",
    " Bash command · from the general-purpose agent",
    " Bash command · from the Explore agent",
    " Bash command · from a subagent",
    " Bash command · from the \"nightly audit\" workflow",
    " Bash command · from a workflow",
    " Bash command · from a remote cloud agent",
    " Bash command · from the lint-fixer plugin",
    " Bash command · from a plugin",
    " Bash command (unsandboxed)",
    " Bash command (runs on build-box-2)",
    " Bash command (unsandboxed) · from the general-purpose agent",
    " PowerShell command",
    " PowerShell command (unsandboxed) · from a subagent",
    " Run command",
    " Run PowerShell command · from the general-purpose agent",
  ])("every title Claude builds for a shell card is proven and declined: %s", title => {
    const pane = titled(title);
    expect(claudeShellCommandCardProven(pane)).toBe(true);
    expect(hit(pane)?.keys).toEqual(["Down"]);
    expect(hit(onNo(pane))?.keys).toEqual(["Enter"]);
  });

  it.each([
    " Bash commands",
    " Bash command · from the general-purpose agent and more",
    " Bash command · sent by someone",
    " Bash command (sandboxed)",
    " Read Bash command",
    " Tool use",
    " Read rooms section markup and email card styles",
  ])("anything else as the first row stays unproven: cancelled with Esc, never Yes (M-4433), then held for a person: %s", title => {
    const pane = titled(title);
    expect(claudeShellCommandCardProven(pane)).toBe(false);
    // M-4433 / Prism #5165 P2: Esc needs Claude's warning in place AND a shell card title (Claude's own, a new suffix allowed);
    // any other first row (a tool's card, a description, another word) stays held, no key.
    const shellTitle = /^[ \t]*(?:Bash command|PowerShell command|Run command|Run PowerShell command)\b/.test(title);
    expect(hit(pane)).toMatchObject({ keys: shellTitle ? ["Escape"] : [], interactionKind: "dangerous_command" });
    expect(hold(pane)).toMatchObject({ keys: [], holdOnly: true, interactionKind: "dangerous_command" });
  });

  it("an MCP row inside the card still keeps it unproven (#4745), the subagent title notwithstanding", () => {
    const pane = LIVE.replace(" Read rooms section markup and email card styles", " mcp__agend__delete (MCP)");
    expect(claudeShellCommandCardProven(pane)).toBe(false);
    expect(hit(pane)?.holdOnly).toBe(true);                     // M-4433: an MCP card is never keyed, not even Esc
  });

  it("two subagent requests with different commands are different requests (identity starts at the title)", () => {
    const d = hit(LIVE)!;
    const other = LIVE.replace("cd /work/tree && sed", "cd /work/other && sed");
    expect(d.requestIdentity!(LIVE)).toContain("Bash command · from the general-purpose agent");
    expect(d.requestIdentity!(LIVE)).not.toBe(d.requestIdentity!(other));
  });

  it("a held dangerous-command card offers its own buttons (1. Yes / 2. No) with the whole command, never an Esc", () => {
    // Held: a row that keeps the proof from passing; the card is still a parseable shell card.
    const held = LIVE.replace(" Read rooms section markup and email card styles", " Tool use");
    const d = hold(held)!;
    expect(d).toMatchObject({ holdOnly: true, interactionKind: "dangerous_command" });
    const card = d.remoteCard!(held)!;
    expect(card).toMatchObject({ kind: "question", title: "Claude Code", cursor: 0, noSkip: true, webOnly: true });
    expect((card as { options: Array<{ n: number; title: string }> }).options.map(o => [o.n, o.title])).toEqual([[1, "Yes"], [2, "No"]]);
    expect((card as { question: string }).question).toContain("cd /work/tree && sed -n '84,88p' src/ui/page.js");
  });

  it("the subagent's card is a shell card to the dashboard's question card too (the whole command, its own identity)", () => {
    const card = selectionCard(LIVE, "Claude Code")!;
    expect(card).not.toBeNull();
    expect((card as { question: string }).question).toContain("cd /work/tree && sed -n '84,88p' src/ui/page.js");
    expect(card.identity).not.toBe(selectionCard(LIVE.replace("/work/tree", "/work/other"), "Claude Code")!.identity);
    expect(SHELL_TITLE.test(TITLE)).toBe(true);
  });
});

/**
 * Real Claude Code 2.1.335 frames from the M-4130 rig (an isolated container: a real fleet, two agents on a loopback mock
 * model; the subagent launched in the background, as on web-claude). Captured on the release tip, where the subagent's
 * cards were held (danger) or matched nothing at all (permission).
 */
describe("M-4130: the real 2.1.335 frames", () => {
  const MAIN = fx("claude-2.1.335-main-danger-rig"), SUB = fx("claude-2.1.335-subagent-danger-rig"), PERM = fx("claude-2.1.335-subagent-bash-permission");

  it("the main agent's dangerous rm: moved to No (Down), then declined (Enter) — Prism #5165 P1", () => {
    expect(MAIN).toMatch(/^ Bash command$/m);
    expect(hit(MAIN)).toMatchObject({ keys: ["Down"], interactionKind: "dangerous_command" });
    expect(hit(onNo(MAIN))).toMatchObject({ keys: ["Enter"], interactionKind: "dangerous_command" });
  });

  it("the background subagent's dangerous rm: moved to No, declined with the blocked notice, never held", () => {
    expect(SUB).toMatch(/^ Bash command · from the general-purpose agent$/m);
    expect(SUB).toMatch(/Esc to cancel · Tab to amend · ctrl\+x ctrl\+k twice to stop background agents/);
    expect(hit(SUB)).toMatchObject({ keys: ["Down"], interactionKind: "dangerous_command" });
    const d = hit(onNo(SUB))!;
    expect(d).toMatchObject({ keys: ["Enter"], interactionKind: "dangerous_command" });
    expect(d.postDismissNotice?.text).toBe(CLAUDE_DANGEROUS_COMMAND_BLOCKED_NOTICE);
  });

  it("the background subagent's Bash permission (four options, background-agents footer): held for a person, with its buttons", () => {
    expect(claudeBashPermissionActive(PERM)).toBe(true);
    const d = hit(PERM)!;
    expect(d).toMatchObject({ keys: [], holdOnly: true, interactionKind: "permission", description: "Claude Bash permission — waiting for a human choice, never auto-approving" });
    const card = d.remoteCard!(PERM) as { options: Array<{ n: number; title: string }>; question: string; cursor: number; noSkip?: true };
    expect(card.options.map(o => o.n)).toEqual([1, 2, 3, 4]);
    expect(card.options[3]!.title).toBe("No");
    expect(card.question).toContain("touch /tmp/sub-perm-probe");
    expect(card).toMatchObject({ cursor: 0, noSkip: true });
  });

  it("the permission card's footer must still be the card's own: an unrelated last row keeps it unrecognised", () => {
    expect(claudeBashPermissionActive(PERM.replace(/Esc to cancel · Tab to amend · ctrl\+x ctrl\+k twice to stop background agents/, "Something else"))).toBe(false);
  });
});

