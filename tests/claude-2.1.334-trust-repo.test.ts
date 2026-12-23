/**
 * Claude Code 2.1.334 (M-4089, the daily upstream watch's MAJOR of 2026-12-02; the host already runs it): the workspace
 * trust dialog for a folder inside a git repository. Launched in a subfolder (the repository root is not the launch folder;
 * flag tengu_quiet_zebra, default on), 2.1.334 adds "This folder is part of the repository at: … Saying yes trusts that
 * whole repository, including anything added there later, and its settings can run commands." and labels the accept row
 * "Yes, I trust this folder and its repository" when that fits the width (label + 4 columns), else the short label.
 * #4735 held that dialog for a person. Since M-5362 (the user's decision) AgEnD answers it like a plain folder's: Down, then
 * Enter. A launch folder or repository root already trusted shows no dialog at all.
 * Real panes from the audit rig (scripts/manual/claude-version-audit trust-repo.sh, OLD=333 NEW=334): pass1's onboarded
 * home, a scratch `git init` repository, launched in <repo>/pkg/sub at 160 and 40 columns and at the root (the control),
 * and with `projects[<sub>]` or `projects[<root>]` pre-trusted as preTrust() writes it.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ClaudeCodeBackend, claudeTrustDialogState } from "../src/backend/claude-code.js";

const pane = (name: string, v = "2.1.334") => readFileSync(new URL(`./fixtures/claude-${v}-${name}.pane.txt`, import.meta.url), "utf8");
const backend = new ClaudeCodeBackend("/tmp/agend-claude-2.1.334-fixture");
type Dialog = { pattern: RegExp; isActive?: (pane: string) => boolean; description: string; keys?: string[]; holdOnly?: boolean; blocksDelivery?: boolean; remoteCard?: unknown; parkedAdvice?: string };
const tables = () => [["startup", backend.getStartupDialogs()], ["runtime", backend.getRuntimeDialogs()]] as Array<[string, Dialog[]]>;
/** The first entry of each table that acts on a pane (the order the watchers use), or null. */
const first = (p: string) => tables().map(([name, t]) => [name, t.find(d => d.isActive ? d.isActive(p) : d.pattern.test(p)) ?? null] as const);
/** The keys each table sends to a pane ("hold" when it holds it for a person, null when nothing acts). */
const answer = (p: string) => first(p).map(([, d]) => d === null ? null : d.holdOnly ? "hold" : d.keys);

const repoPanes = {
  "160 columns, long label": "trust-repo-subfolder",
  "160 columns, cursor on accept": "trust-repo-subfolder-cursor-accept",
  "40 columns, short label": "trust-repo-subfolder-40",
};

describe("Claude Code 2.1.334: the trust dialog in a subfolder of a git repository (real panes)", () => {
  it("is recognised at both widths, with both labels, as a trust dialog", () => {
    expect(pane("trust-repo-subfolder")).toMatch(/^   Yes, I trust this folder and its repository$/m);
    expect(pane("trust-repo-subfolder-40")).toMatch(/^ {3}Yes, I trust this folder$/m);
    for (const [label, name] of Object.entries(repoPanes)) {
      const p = pane(name);
      expect(claudeTrustDialogState(p).active, label).toBe(true);
    }
    expect(claudeTrustDialogState(pane("trust-repo-subfolder")).cursor).toBe("decline");
    expect(claudeTrustDialogState(pane("trust-repo-subfolder-cursor-accept")).cursor).toBe("accept");
  });

  it("it is answered like a plain folder's in both tables, at both widths: Down from No, Enter on Yes (M-5362)", () => {
    expect(answer(pane("trust-repo-subfolder"))).toEqual([["Down"], ["Down"]]);
    expect(answer(pane("trust-repo-subfolder-40"))).toEqual([["Down"], ["Down"]]);
    expect(answer(pane("trust-repo-subfolder-cursor-accept"))).toEqual([["Enter"], ["Enter"]]);
    for (const name of Object.values(repoPanes)) for (const [, d] of first(pane(name))) expect(d).toMatchObject({ blocksDelivery: true });
  });

  it("a plain folder is still trusted on its own: the repository root (2.1.334) and 2.1.333 — Down, then Enter", () => {
    for (const p of [pane("trust-repo-root"), pane("trust-dialog", "2.1.333")]) {
      expect(p).not.toContain("part of the repository");
      expect(claudeTrustDialogState(p)).toEqual({ active: true, cursor: "decline", declineLabel: "No, exit" });
      expect(answer(p)).toEqual([["Down"], ["Down"]]);
      const onAccept = p.replace(/^ ❯ No, exit$/m, "   No, exit").replace(/^ {3}Yes, I trust this folder$/m, " ❯ Yes, I trust this folder");
      expect(claudeTrustDialogState(onAccept).cursor).toBe("accept");
      expect(answer(onAccept)).toEqual([["Enter"], ["Enter"]]);
    }
  });

  it("a launch folder or repository root already trusted (as preTrust writes it) shows no dialog: straight to the prompt", () => {
    for (const name of ["trust-repo-pretrusted-sub", "trust-repo-pretrusted-root", "trust-repo-subfolder-after"]) {
      const p = pane(name);
      expect(p, name).toContain("Claude Code v2.1.334");
      expect(claudeTrustDialogState(p).active, name).toBe(false);
      expect(first(p).filter(([, d]) => d?.description.startsWith("Claude workspace trust dialog")), name).toEqual([]);
    }
  });

  it("only the known labels: a longer or reworded accept row is not taken for the trust dialog", () => {
    const p = pane("trust-repo-subfolder-cursor-accept");
    // M-4821: "Yes, I trust this repository" is 2.1.353's own accepting row now (claude-2.1.353-screens.test.ts), so it left
    // this list.
    for (const row of ["Yes, I trust this folder and its repository and more", "Yes, I trust this repo", "Yes, I trust this folder and its repo"]) {
      expect(claudeTrustDialogState(p.replace("Yes, I trust this folder and its repository", row)).active, row).toBe(false);
    }
  });
});
