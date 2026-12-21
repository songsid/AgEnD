/**
 * Claude Code 2.1.353 audit (M-4821; the CLI watch's MAJOR, hard=16; the host had already auto-updated). 2.1.353 rewrote
 * the workspace trust dialog: "Accessing workspace:" / "Quick safety check: …" are gone, and the title is a row of its own:
 * - "Trust this folder?" (a plain folder, a repository root): "No, exit" / "Yes, I trust this folder";
 * - "Trust this repository?" (a subfolder of a repository; the path shown is the repository's root): "No, exit" / "Yes, I
 *   trust this repository";
 * - "Trust this repository and your home folder?" ("Yes, I trust this repository and my home folder") and "Trust every
 *   worktree listed in this folder, now or later?" ("Yes, trust every listed worktree"): the binary's strings, not reached
 *   offline, so synthetic below (the real 2.1.353 screen with only the title and the accepting row changed);
 * - its non-exiting declines: "No, continue without its permissions" (the backstop, 2.1.352: "… these permissions"), "No,
 *   continue without trusting the repository", "No, continue without this folder's plugins and agent hooks".
 * Without this, AgEnD saw no trust dialog on 2.1.353 at all: a launch the pre-trust does not cover sat at it, neither
 * answered nor held — and a repository subfolder's "Yes, I trust this repository" missed even the dialog's pattern.
 *
 * Real panes from the isolated audit rig (scripts/manual/claude-version-audit m4781-screens.sh, OLD=352 NEW=353: loopback
 * only, a private tmux socket, scratch homes, a mock API; paths written as /home/user/project). The other audited screens
 * (a Read outside the folder, a project .mcp.json server's approval and tool card, `--resume` of a missing id) match
 * 2.1.352 apart from a "● " on the in-progress row. The cold-resume prompt keeps "Resume this conversation?" and its body;
 * 2.1.353 only drops the never-seen "Continue this conversation?" variant and the optional draft sentence, both of which
 * AgEnD reads as optional.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ClaudeCodeBackend, claudeTrustDialogState, claudeTrustRepositoryScope } from "../src/backend/claude-code.js";

const fx = (name: string) => readFileSync(new URL(`./fixtures/${name}.pane.txt`, import.meta.url), "utf8");
const pane353 = (name: string) => fx(`claude-2.1.353-m4821-${name}`);
const pane352 = (name: string) => fx(`claude-2.1.352-m4781-${name}`);
const backend = new ClaudeCodeBackend("/tmp/agend-claude-2.1.353-fixture");
type Dialog = { pattern: RegExp; isActive?: (pane: string) => boolean; description: string; keys?: string[]; holdOnly?: boolean };
const tables = () => [backend.getStartupDialogs(), backend.getRuntimeDialogs()] as Dialog[][];
/** What each table does on a pane: the first entry that acts (the watchers' order) — its keys, "hold", or null. */
const answer = (p: string) => tables().map(t => { const d = t.find(e => (e.isActive ? e.isActive(p) : e.pattern.test(p))); return d ? { what: d.description, act: d.holdOnly ? "hold" : d.keys } : null; });
const act = (p: string) => answer(p).map(a => a?.act ?? null);

// M-4825: the repository subfolder's "Trust this repository?" is answered now (2.1.352 held its repository dialog), below.
const SAME_AS_352 = ["trust-plain", "trust-repo-root", "trust-plain-12rows",
  "read-outside-card", "mcp-json-approval", "mcp-json-tool-card", "resume-missing-id"];

describe("M-4821: Claude Code 2.1.353 — AgEnD does on every audited screen what it does on 2.1.352", () => {
  for (const s of SAME_AS_352) {
    it(`${s}: the same answer from the startup and runtime tables on both versions`, () => {
      expect(answer(pane353(s))).toEqual(answer(pane352(s)));
    });
  }
});

describe("M-4821: the 2.1.353 trust dialog", () => {
  it("a plain folder and a repository root: \"Trust this folder?\", folder scope, Down then Enter", () => {
    for (const s of ["trust-plain", "trust-repo-root", "trust-plain-12rows"]) {
      const p = pane353(s);
      expect(p).toContain("Trust this folder?");
      expect(p).not.toMatch(/Accessing workspace|Quick safety check/);
      expect(claudeTrustDialogState(p)).toEqual({ active: true, cursor: "decline", declineLabel: "No, exit" });
      expect(claudeTrustRepositoryScope(p)).toBe(false);
      expect(act(p)).toEqual([["Down"], ["Down"]]);
    }
    expect(claudeTrustDialogState(pane353("trust-plain-down")).cursor).toBe("accept");
    expect(act(pane353("trust-plain-down"))).toEqual([["Enter"], ["Enter"]]);
  });

  it("M-4825: a repository subfolder's \"Trust this repository?\" is answered like folder trust: Down, then Enter, at 160 and 60 columns", () => {
    for (const s of ["trust-repo-subfolder", "trust-repo-subfolder-60"]) {
      const p = pane353(s);
      expect(p).toContain("Trust this repository?");
      expect(claudeTrustDialogState(p)).toEqual({ active: true, cursor: "decline", declineLabel: "No, exit" });
      expect(claudeTrustRepositoryScope(p)).toBe(true);
      expect(act(p)).toEqual([["Down"], ["Down"]]);
    }
    expect(act(pane353("trust-repo-subfolder-down"))).toEqual([["Enter"], ["Enter"]]);
  });

  it("M-4825: it is answered where the filesystem says the launch folder is a repository subfolder too; a folder-labelled screen there stays held", () => {
    const inRepo = new ClaudeCodeBackend("/tmp/agend-claude-2.1.353-fixture-repo");
    (inRepo as unknown as { launchRepositoryScope: boolean }).launchRepositoryScope = true;
    const actIn = (p: string) => ([inRepo.getStartupDialogs(), inRepo.getRuntimeDialogs()] as Dialog[][])
      .map(t => { const d = t.find(e => (e.isActive ? e.isActive(p) : e.pattern.test(p))); return d ? (d.holdOnly ? "hold" : d.keys) : null; });
    expect(actIn(pane353("trust-repo-subfolder"))).toEqual([["Down"], ["Down"]]);
    expect(actIn(pane353("trust-repo-subfolder-down"))).toEqual([["Enter"], ["Enter"]]);
    expect(actIn(pane353("trust-plain"))).toEqual(["hold", "hold"]);
    expect(actIn(pane352("trust-repo-subfolder"))).toEqual(["hold", "hold"]);
  });

  it("M-4825: only that exact title and row — a longer title, another accepting row, or the older repository wording stays held", () => {
    const p = pane353("trust-repo-subfolder");
    expect(act(p.replace(" Trust this repository?", " Trust this repository and your home folder?"))).toEqual(["hold", "hold"]);
    expect(act(p.replace("Yes, I trust this repository", "Yes, I trust this folder and its repository"))).toEqual(["hold", "hold"]);
    for (const s of ["trust-repo-subfolder", "trust-repo-subfolder-60"]) expect(act(pane352(s))).toEqual(["hold", "hold"]);
  });

  const swap = (p: string, title: string, accept: string) => p.replace(" Trust this folder?", ` ${title}`).replace("Yes, I trust this folder", accept);
  it("the home-folder and every-worktree titles (synthetic on the real screen) are repository scope too: held", () => {
    const base = pane353("trust-plain");
    for (const [title, accept] of [["Trust this repository and your home folder?", "Yes, I trust this repository and my home folder"],
      ["Trust every worktree listed in this folder, now or later?", "Yes, trust every listed worktree"]] as const) {
      const p = swap(base, title, accept);
      expect(claudeTrustDialogState(p).active).toBe(true);
      expect(claudeTrustRepositoryScope(p)).toBe(true);
      expect(act(p)).toEqual(["hold", "hold"]);
      expect(act(p.replace("❯ No, exit", "  No, exit").replace(`  ${accept}`, `❯ ${accept}`))).toEqual(["hold", "hold"]);
    }
  });

  it("the folder dialog's non-exiting declines are read; on folder scope Enter keeps going without the extra trust", () => {
    const base = pane353("trust-plain");
    for (const decline of ["No, continue without its permissions", "No, continue without this folder's plugins and agent hooks"]) {
      const p = base.replace("No, exit", decline);
      expect(claudeTrustDialogState(p)).toEqual({ active: true, cursor: "decline", declineLabel: decline });
      expect(act(p)).toEqual([["Enter"], ["Enter"]]);
    }
    const repo = pane353("trust-repo-subfolder").replace("No, exit", "No, continue without trusting the repository");
    expect(claudeTrustDialogState(repo).declineLabel).toBe("No, continue without trusting the repository");
    expect(act(repo)).toEqual([["Enter"], ["Enter"]]);   // M-4825: the same non-exiting Enter as on folder scope
  });

  it("a quoted title or another dialog's wording is not the trust dialog", () => {
    const base = pane353("trust-plain");
    expect(claudeTrustDialogState(base.replace(" Trust this folder?", " Add and trust this folder?")).active).toBe(false);
    expect(claudeTrustDialogState(base.replace(" Trust this folder?", "   Should I trust this folder? Trust this folder? he asked")).active).toBe(false);
  });

  it("M-4836: CRLF panes keep home-folder and every-worktree prompts held (never auto-accepted)", () => {
    const crlf = (p: string) => p.replace(/\r?\n/g, "\r\n");
    const base = pane353("trust-plain");
    for (const [title, accept] of [["Trust this repository and your home folder?", "Yes, I trust this repository and my home folder"],
      ["Trust every worktree listed in this folder, now or later?", "Yes, trust every listed worktree"]] as const) {
      const p = crlf(swap(base, title, accept));
      expect(claudeTrustDialogState(p).active).toBe(true);
      expect(claudeTrustRepositoryScope(p)).toBe(true);
      expect(act(p)).toEqual(["hold", "hold"]);
      expect(act(p.replace("❯ No, exit", "  No, exit").replace(`  ${accept}`, `❯ ${accept}`))).toEqual(["hold", "hold"]);
    }
  });

  it("M-4836: CRLF panes still answer \"Trust this repository?\" in a subfolder, while keeping folder-labelled screens held", () => {
    const crlf = (p: string) => p.replace(/\r?\n/g, "\r\n");
    const inRepo = new ClaudeCodeBackend("/tmp/agend-claude-2.1.353-fixture-repo-crlf");
    (inRepo as unknown as { launchRepositoryScope: boolean }).launchRepositoryScope = true;
    const actIn = (p: string) => ([inRepo.getStartupDialogs(), inRepo.getRuntimeDialogs()] as Dialog[][])
      .map(t => { const d = t.find(e => (e.isActive ? e.isActive(p) : e.pattern.test(p))); return d ? (d.holdOnly ? "hold" : d.keys) : null; });
    expect(claudeTrustRepositoryScope(crlf(pane353("trust-repo-subfolder")))).toBe(true);
    expect(actIn(crlf(pane353("trust-repo-subfolder")))).toEqual([["Down"], ["Down"]]);
    expect(actIn(crlf(pane353("trust-repo-subfolder-down")))).toEqual([["Enter"], ["Enter"]]);
    expect(actIn(crlf(pane353("trust-plain")))).toEqual(["hold", "hold"]);
  });
});
