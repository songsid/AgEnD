/**
 * M-4945: Claude Code 2.1.353's dangerous-command card (with the auto-block countdown under AgEnD's bypass launch, without
 * it in default mode) went unrecognised when its command is taller than the card's box: a scroll row ("↑ 7 more lines")
 * sits between "2. No" and the footer, and the prompt reader wanted only the footer there. m365 sat at such a card with its
 * interaction "clear" (12-21). A narrow pane also wraps the countdown's tail onto its own row, which the warning reader
 * refused, so the agent's notice lost the danger detail.
 *
 * Real panes from the isolated rig (scripts/manual/claude-version-audit/m4945-danger.sh: a loopback-only network
 * namespace, its own tmpfs /tmp, scratch homes, the mock API; the host's 2.1.353 binary; paths written as
 * /home/user/project). The commands are the shapes 2.1.353 can't parse the way the shell will: nested command
 * substitutions (short), and the same under 40 echo lines (tall). Decision e836a515: answer No, never Yes; a tall card
 * whose title scrolled away is declined with Esc when Claude's own warning is in its place (#5906), else held for a person.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ClaudeCodeBackend, claudeDangerWarning, claudeDangerousCommandPromptState } from "../src/backend/claude-code.js";

const pane = (name: string) => readFileSync(new URL(`./fixtures/claude-2.1.353-m4945-${name}.pane.txt`, import.meta.url), "utf8");
const backend = new ClaudeCodeBackend("/tmp/agend-claude-m4945-fixture");
type Dialog = { pattern: RegExp; isActive?: (p: string) => boolean; description: string; keys?: string[]; holdOnly?: boolean };
/** What each table (startup, runtime) does on a pane: its keys, "hold", or null. */
const act = (p: string) => ([backend.getStartupDialogs(), backend.getRuntimeDialogs()] as Dialog[][])
  .map(t => { const d = t.find(e => (e.isActive ? e.isActive(p) : e.pattern.test(p))); return d ? (d.holdOnly ? "hold" : d.keys) : null; })[1];

describe("M-4945: a tall dangerous-command card (scroll row under the options)", () => {
  it("is recognised, and with its title scrolled off screen it is declined with Esc, never Yes (#5906)", () => {
    for (const n of ["tall-titleless-bypass-160", "tall-titleless-bypass-80", "tall-titleless-default-160-down"]) {
      const p = pane(n);
      expect(p).toMatch(/^[ \t]*↑ \d+ more lines$/m);
      expect(claudeDangerousCommandPromptState(p).active, n).toBe(true);
      expect(act(p), n).toEqual(["Escape"]);
    }
  });

  it("only Claude's scroll row counts: other text in that place still turns the reading off", () => {
    const p = pane("tall-titleless-bypass-160");
    for (const other of ["↑ 7 more linez", "Some other output", "↑ seven more lines"]) {
      expect(claudeDangerousCommandPromptState(p.replace(/↑ \d+ more lines/, other)).active, other).toBe(false);
    }
    // The scroll row is never taken for the footer: without the footer the card is not live.
    expect(claudeDangerousCommandPromptState(p.replace(/^.*esc to cancel.*$/m, "")).active).toBe(false);
  });
});

describe("M-4945: a tall card with its title on screen", () => {
  it("is answered No in an 80-row window (real, no scroll row), and in m365's shape with the scroll row", () => {
    expect(act(pane("tall-bypass-160"))).toEqual(["Down"]);
    expect(act(pane("tall-default-80-down"))).toEqual(["Enter"]);
    // m365 (12-21): the title, the box, then "↑ 10 more lines" between "2. No" and the footer. Synthetic: the real
    // 80-row card above with that row added where m365's pane had it (its raw stream; no capture-pane of it exists).
    const m365 = pane("tall-titled-scroll-bypass-160.SYNTHETIC");
    expect(m365).toMatch(/^[ \t]*Bash command/m);
    expect(claudeDangerousCommandPromptState(m365)).toEqual({ active: true, cursor: "yes" });
    expect(claudeDangerWarning(m365)).toEqual({ op: "rm" });
    expect(act(m365)).toEqual(["Down"]);
    expect(act(m365.replace("❯ 1. Yes", "  1. Yes").replace("   2. No", " ❯ 2. No"))).toEqual(["Enter"]);
  });
});

describe("M-4945: the short card, at 160 and 80 columns, bypass and default", () => {
  it("is answered No (Down, then Enter), as before", () => {
    for (const n of ["short-bypass-160", "short-bypass-80", "short-default-160"]) expect(act(pane(n)), n).toEqual(["Down"]);
    for (const n of ["short-bypass-160-down", "short-default-80-down"]) expect(act(pane(n)), n).toEqual(["Enter"]);
  });

  it("reads the warning when an 80-column pane wraps the countdown's tail onto its own row", () => {
    const p = pane("short-bypass-80");
    expect(p).toMatch(/^[ \t]*up an unattended session$/m);
    expect(claudeDangerWarning(p)).toEqual({ op: "rm" });
    expect(claudeDangerWarning(pane("short-bypass-160"))).toEqual({ op: "rm" });
    // A row there that does not complete Claude's countdown is not part of it.
    expect(claudeDangerWarning(p.replace(/^([ \t]*)up an unattended session$/m, "$1and then something else"))).toBeNull();
  });

  it("leaves the ordinary Bash permission card (a heredoc in default mode) to its own handling", () => {
    expect(claudeDangerousCommandPromptState(pane("heredoc-default-160-bash-card")).active).toBe(false);
  });
});
