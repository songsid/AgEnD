/**
 * M-4359: Claude Code 2.1.341 writes the key word of every dialog hint row in lower case ("enter to confirm · esc to
 * cancel"). Every detector that reads a hint row takes either case. This corpus check covers the dialogs no 2.1.341
 * capture reaches (the classifier-billing and auto-mode screens, the gateway sign-in, the usage-credits picker, the
 * Windows shell card …): each Claude fixture in tests/fixtures, with its hint keys lower-cased as 2.1.341 writes them,
 * must be read exactly as the original by every table and reader.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ClaudeCodeBackend, claudeAutoModeNudgeState, claudeClassifierBillingActive, claudeClassifierBillingCard, claudeTerminalSetupActive } from "../src/backend/claude-code.js";
import { claudeUsageCreditsPrompt } from "../src/backend/claude-usage-credits.js";
import { createNativePaneBackend } from "../src/backend/native-pane.js";

const dir = new URL("./fixtures/", import.meta.url);
const names = readdirSync(dir).filter(n => /^claude-.*\.pane\.txt$/.test(n) && statSync(new URL(n, dir)).isFile());
const backend = new ClaudeCodeBackend("/tmp/agend-claude-hint-case-fixture");
const native = createNativePaneBackend("claude-code", () => ({ sessionId: null, contextPercentage: null, statusLineItems: null, resumes: false }));
type Dialog = { pattern: RegExp; isActive?: (pane: string) => boolean; description: string; keys?: string[] };
const acts = (table: Dialog[], p: string) => table.filter(d => (d.isActive ? d.isActive(p) : d.pattern.test(p))).map(d => [d.description, d.keys]);
const read = (p: string) => ({
  startup: acts(backend.getStartupDialogs() as Dialog[], p),
  runtime: acts(backend.getRuntimeDialogs() as Dialog[], p),
  native: acts(native.getRuntimeDialogs!() as Dialog[], p),
  credits: claudeUsageCreditsPrompt(p),
  ready: backend.getReadyPattern().test(p),
});
/** 2.1.341's form: the key word at the start of a hint row, or after a " · ", lower case ("Press Enter …" is unchanged). */
export const lowerHints = (p: string) => p.replace(/(^[ \t]*|· )(Enter|Esc|Escape|Tab)( to )/gm, (_m, a: string, k: string, b: string) => `${a}${k.toLowerCase()}${b}`);

describe("M-4359: every Claude fixture reads the same with its hint keys lower-cased", () => {
  const changed = names.filter(n => { const p = readFileSync(new URL(n, dir), "utf8"); return lowerHints(p) !== p; });
  it("the corpus has hint rows to change", () => {
    expect(changed.length).toBeGreaterThan(100);
  });
  it.each(changed)("%s", name => {
    const p = readFileSync(new URL(name, dir), "utf8");
    expect(read(lowerHints(p))).toEqual(read(p));
  });
  it("…and the check is not vacuous: an unknown key word in front of `to confirm` changes what the trust dialog reads", () => {
    const p = readFileSync(new URL("claude-2.1.340-trust-dialog.pane.txt", dir), "utf8");
    const odd = p.replace(/^( +)Enter to confirm/m, "$1Center to confirm");
    expect(odd).not.toEqual(p);
    expect(read(odd)).not.toEqual(read(p));
  });
});

describe("M-4359: the readers no corpus screen reaches through the tables, each in 2.1.341's case", () => {
  const fixture = (n: string) => readFileSync(new URL(n, dir), "utf8");
  it("the classifier-billing notice (`enter to continue · esc to cancel`): recognised, the same card", () => {
    for (const n of ["claude-2.1.335-classifier-billing-gateway.pane.txt", "claude-2.1.335-classifier-billing-rig.pane.txt"]) {
      const p = fixture(n), low = lowerHints(p);
      expect(low, n).toMatch(/^  enter to continue · esc to cancel$/m);
      expect(claudeClassifierBillingActive(low), n).toBe(true);
      expect(claudeClassifierBillingCard(low), n).toEqual(claudeClassifierBillingCard(p));
    }
  });
  it("the auto-mode nudge with its waiting footer (`↑/↓ to choose · esc to cancel`): still read, cursor and all", () => {
    for (const n of ["claude-2.1.334-auto-nudge.pane.txt", "claude-2.1.334-auto-nudge-down.pane.txt"]) {
      const p = fixture(n).replace(/^( +(?:❯ )?No, keep manual mode)\n/m, "$1\n\n  Not answered yet · ↑/↓ to choose · Esc to cancel\n");
      expect(p, n).not.toEqual(fixture(n));
      const low = lowerHints(p);
      expect(low, n).toContain("↑/↓ to choose · esc to cancel");
      expect(claudeAutoModeNudgeState(low), n).toEqual(claudeAutoModeNudgeState(p));
      expect(claudeAutoModeNudgeState(low).active, n).toBe(true);
    }
  });
  it("the terminal-setup offer (`enter to confirm · esc to skip`, source-derived as in claude-dialogs-1074)", () => {
    const p = [" Use Claude Code's terminal setup?", " For the optimal coding experience, enable the recommended settings",
      " for your terminal: Shift+Enter for newlines", " ❯ Yes, use recommended settings", "   No, maybe later with /terminal-setup",
      " enter to confirm · esc to skip"].join("\n");
    expect(claudeTerminalSetupActive(p)).toBe(true);
    expect(acts(backend.getStartupDialogs() as Dialog[], p).find(([d]) => String(d).includes("terminal-setup"))?.[1]).toEqual(["Escape"]);
  });
});
