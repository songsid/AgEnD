/**
 * Claude Code 2.1.334 (M-4089, the daily upstream watch's MAJOR of 2026-12-02; the host already runs it): the workspace
 * trust dialog for a folder inside a git repository. Launched in a subfolder (the repository root is not the launch folder;
 * flag tengu_quiet_zebra, default on), 2.1.334 adds "This folder is part of the repository at: …" and labels the accept row
 * "Yes, I trust this folder and its repository" when that fits the width (label + 4 columns), else the short label. The
 * old TRUST_ACCEPT_ROW was anchored to the short label, so the dialog read as not active and a fresh agent in such a
 * folder stayed parked at it: no Down, no Enter.
 * Real panes from the audit rig (scripts/manual/claude-version-audit trust-repo.sh, OLD=333 NEW=334): pass1's onboarded
 * home, a scratch `git init` repository, launched in <repo>/pkg/sub at 160 and 40 columns and at the root (the control);
 * 2.1.333 shows the short label in every case.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ClaudeCodeBackend, claudeTrustDialogState } from "../src/backend/claude-code.js";

const pane = (name: string, v = "2.1.334") => readFileSync(new URL(`./fixtures/claude-${v}-${name}.pane.txt`, import.meta.url), "utf8");
const backend = new ClaudeCodeBackend("/tmp/agend-claude-2.1.334-fixture");
type Dialog = { pattern: RegExp; isActive?: (pane: string) => boolean; description: string; keys?: string[] };
/** The trust-dialog entries of each table that would act on a pane, by the keys they send. */
const trustKeys = (p: string) => [backend.getStartupDialogs(), backend.getRuntimeDialogs()].map(table =>
  (table as Dialog[]).filter(d => d.description.startsWith("Claude workspace trust dialog") && (d.isActive ? d.isActive(p) : d.pattern.test(p))).map(d => d.keys));

describe("Claude Code 2.1.334: the trust dialog in a subfolder of a git repository (real panes)", () => {
  it("the long label: read as the trust dialog, cursor on 'No, exit'", () => {
    const p = pane("trust-repo-subfolder");
    expect(p).toMatch(/^   Yes, I trust this folder and its repository$/m);
    expect(p).toContain("This folder is part of the repository at:");
    expect(claudeTrustDialogState(p)).toEqual({ active: true, cursor: "decline", declineLabel: "No, exit" });
  });

  it("is trusted without a person, as a plain folder: Down onto the accept row, then Enter, then the ready prompt", () => {
    expect(trustKeys(pane("trust-repo-subfolder"))).toEqual([[["Down"]], [["Down"]]]);
    const accept = pane("trust-repo-subfolder-cursor-accept");
    expect(accept).toMatch(/^ ❯ Yes, I trust this folder and its repository$/m);
    expect(claudeTrustDialogState(accept)).toEqual({ active: true, cursor: "accept", declineLabel: "No, exit" });
    expect(trustKeys(accept)).toEqual([[["Enter"]], [["Enter"]]]);
    const after = pane("trust-repo-subfolder-after");
    expect(after).toContain("Claude Code v2.1.334");
    expect(claudeTrustDialogState(after).active).toBe(false);
  });

  it("the short label still: too narrow for the long one (40 columns), at the repository root, and on 2.1.333", () => {
    for (const p of [pane("trust-repo-subfolder-40"), pane("trust-repo-root"), pane("trust-dialog", "2.1.333")]) {
      expect(p).toMatch(/^ {3}Yes, I trust this folder$/m);
      expect(claudeTrustDialogState(p)).toEqual({ active: true, cursor: "decline", declineLabel: "No, exit" });
      expect(trustKeys(p)).toEqual([[["Down"]], [["Down"]]]);
    }
    expect(pane("trust-repo-subfolder-40")).toContain("This folder is part of the repository");
    expect(pane("trust-repo-root")).not.toContain("part of the repository");
  });

  it("only those two labels: a longer or reworded accept row is not taken for the trust dialog", () => {
    const p = pane("trust-repo-subfolder-cursor-accept");
    for (const row of ["Yes, I trust this folder and its repository and more", "Yes, I trust this repository", "Yes, I trust this folder and its repo"]) {
      expect(claudeTrustDialogState(p.replace("Yes, I trust this folder and its repository", row)).active, row).toBe(false);
    }
  });
});
