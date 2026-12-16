/**
 * Claude Code 2.1.348 audit (M-4644; the daily upstream watch's MAJOR for 2.1.347 → 2.1.348, hard=4; the host had already
 * self-updated to it). The screens AgEnD acts on, captured from the real 2.1.348 binary (sha256 4b9d91c4…) with the audit rig
 * (scripts/manual/claude-version-audit, OLD=347 NEW=348): an isolated HOME, a private tmux socket, a local Anthropic mock,
 * most through the production writeConfig + buildCommand. Every pass1, m4447, auto-mode and sign-in screen was captured from
 * 2.1.347 the same way, and the production predicates read both versions alike — apart from the one below.
 *
 * One detector change: the onboarding theme picker dropped its "Syntax theme: …" row and ends with a key hint,
 * "↑/↓ to navigate · enter to continue · ctrl+t to disable highlighting". The strict reader did not know that row, so a fresh
 * profile's first launch was not answered (no Enter on the highlighted theme). The hint is read now.
 *
 * The precheck's flags, read:
 * - "Change effort level?" (SWITCH_TITLE) is gone: 2.1.348 no longer confirms an effort change. A warm-cache `/effort low` sets
 *   the level at once on both versions in the rig; "Switch model?" is unchanged. The old title stays read for older versions.
 * - The cold-resume body (COLD_RESUME_BODY) has the same words; the new strings belong to a second prompt, "Continue this
 *   conversation?" ("…so to continue, Claude has to re-read all N tokens", "Compact, then continue"), behind a server gate the
 *   offline rig did not reach (not the new `tengu_quilted_fern`). Never seen live: its title is now held for a person.
 * - The cold-resume prompt, live (live.mts 348-lookup, -nolookup, -summary-lookup, -summary-noidle, -summary-lookup-80 and four
 *   tengu_quilted_fern cases): 9/9 PASS; 2.1.347 4/4 as control.
 * Provenance: the "2.1.347 → 2.1.348" section of scripts/manual/claude-version-audit/README.md.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  ClaudeCodeBackend, claudeAutoModeNudgeState, claudeBackgroundWorkExitActive, claudeColdResumePromptState, claudeLoginScreenActive,
  claudeSwitchDialog, claudeThemePickerActive, readClaudeInputBox,
} from "../src/backend/claude-code.js";

const pane = (name: string) => readFileSync(new URL(`./fixtures/claude-2.1.348-${name}.pane.txt`, import.meta.url), "utf8");
const old = (name: string) => readFileSync(new URL(`./fixtures/${name}.pane.txt`, import.meta.url), "utf8");
const backend = new ClaudeCodeBackend("/tmp/agend-claude-2.1.348-fixture");
type Dialog = { pattern: RegExp; isActive?: (pane: string) => boolean; description: string; keys?: string[]; holdOnly?: boolean };
const acting = (dialogs: Dialog[], p: string) => dialogs.filter(d => (d.isActive ? d.isActive(p) : d.pattern.test(p)));
const runtime = (p: string) => acting(backend.getRuntimeDialogs(), p).map(d => d.description);
const startup = (p: string) => acting(backend.getStartupDialogs?.() ?? [], p);

describe("Claude Code 2.1.348 screens (real panes)", () => {
  it("are 2.1.348 captures", () => {
    expect(pane("ready-statusline")).toContain("Claude Code v2.1.348");
  });

  it("onboarding: sign-in held, security notes continued", () => {
    expect(runtime(pane("onboarding-login-method"))).toEqual([expect.stringContaining("sign-in screen")]);
    expect(runtime(pane("onboarding-oauth-url"))).toEqual([expect.stringContaining("sign-in screen")]);
    expect(claudeLoginScreenActive(pane("onboarding-oauth-url"))).toBe(true);
    expect(runtime(pane("security-notes"))).toEqual([expect.stringContaining("security notes")]);
  });

  it("the trust dialog of a repository holding the home folder: its security-guide link changes nothing", () => {
    const p = pane("trust-home-repo");
    expect(p).toContain("Security guide: https://code.claude.com/docs/en/security");
    expect(runtime(p)).toEqual(expect.arrayContaining([expect.stringContaining("workspace trust dialog")]));
  });

  it("the ready composer (production statusline) shows no dialog or spinner, with the new '← for agents' hint", () => {
    for (const name of ["ready-statusline", "after-turn", "prod-first-bypass"]) {
      const p = pane(name);
      expect(backend.getReadyPattern().test(p), name).toBe(true);
      expect(backend.getBusyPattern().test(p), name).toBe(false);
      expect(runtime(p), name).toEqual([]);
    }
    expect(pane("prod-first-bypass")).toContain("bypass permissions on (shift+tab to cycle) · ← for agents");
  });

  it("a running turn is busy by its spinner, with and without the statusline", () => {
    expect(backend.getBusyPattern().test(pane("busy-statusline"))).toBe(true);
    expect(backend.getBusyPattern().test(pane("busy-no-statusline"))).toBe(true);
  });

  it("the input box (#1200) and the native queue (#1169) read as in 2.1.347", () => {
    expect(readClaudeInputBox(pane("ready-statusline"))).toEqual({ text: "", collapsedPastes: 0 });
    expect(readClaudeInputBox(pane("busy-pasted"))).toEqual({ text: "queued while busy MARKQ", collapsedPastes: 0 });
    expect(readClaudeInputBox(pane("paste-placeholder"))).toEqual({ text: "[Pasted text #1 +4 lines]", collapsedPastes: 1 });
    expect(readClaudeInputBox(pane("paste-expanded-same-words"))).toEqual({
      text: "same words start this paste\nmiddle line\nend with same words start this paste", collapsedPastes: 0,
    });
    const q = pane("busy-queued");
    expect(q).toMatch(/^  ⎿  Queued · ctrl\+x ctrl\+s to send now$/m);
    expect(readClaudeInputBox(q)).toEqual({ text: "", collapsedPastes: 0, queued: true });
  });

  it("unanswered by design, as before: the API-key dialog keeps its safe default and no table presses Enter", () => {
    const p = pane("api-key-dialog");
    expect(p).toContain("❯ No (recommended)");
    for (const table of [backend.getStartupDialogs(), backend.getRuntimeDialogs()]) expect(acting(table, p).flatMap(d => d.keys ?? [])).not.toContain("Enter");
  });

  it("the Background work exit prompt is held, never answered, and blocks the quit (#1217)", () => {
    const p = pane("background-work-exit");
    expect(claudeBackgroundWorkExitActive(p)).toBe(true);
    expect(backend.quitBlockedByDialog(p)).toBe(true);
    expect(acting(backend.getRuntimeDialogs(), p).map(d => [d.keys, d.holdOnly])).toEqual([[[], true]]);
  });

  it("--continue with nothing to continue says so in the words resumeMissingPattern knows", () => {
    expect(backend.resumeMissingPattern().test(pane("continue-no-conversation"))).toBe(true);
  });

  it("read by nothing, as in 2.1.347: the --add-dir dialog, the Read-outside prompt (M-4450), /teleport, the usage-limit pause", () => {
    for (const name of ["add-dir-dialog", "read-outside-prompt", "teleport-api-key", "teleport-loading", "usage-limit-pause"]) {
      expect(acting(backend.getRuntimeDialogs(), pane(name)).flatMap(d => d.keys ?? []), name).toEqual([]);
    }
  });

  it("the auto-mode nudge, Auto mode behind a gateway and the cut MCP tool prompt read as in 2.1.347", () => {
    expect(claudeAutoModeNudgeState(pane("auto-nudge"))).toEqual({ active: true, cursor: "yes" });
    expect(claudeAutoModeNudgeState(pane("auto-nudge-down"))).toEqual({ active: true, cursor: "no" });
    expect(claudeAutoModeNudgeState(pane("auto-nudge-answered")).active).toBe(false);
    expect(claudeAutoModeNudgeState(pane("mcpcut-start"))).toEqual({ active: true, cursor: "yes" });
    expect(runtime(pane("auto-gateway"))).toEqual([expect.stringContaining("Auto mode can't check actions")]);
    for (const name of ["mcp-tool-prompt-3opt-cut", "mcp-tool-prompt-3opt-cut-down"]) {
      expect(runtime(pane(name)), name).toEqual([expect.stringContaining("MCP tool permission")]);
    }
  });
});

describe("M-4644: the onboarding theme picker's new key hint", () => {
  it("the capture: no 'Syntax theme:' row, the hint as the screen's last row", () => {
    for (const name of ["onboarding-theme", "onboarding-theme-first-run"]) {
      const p = pane(name);
      expect(p, name).not.toContain("Syntax theme:");
      expect(p.trimEnd().split("\n").at(-1), name).toBe(" ↑/↓ to navigate · enter to continue · ctrl+t to disable highlighting");
    }
  });

  it("is accepted with Enter, at start-up and at runtime", () => {
    for (const name of ["onboarding-theme", "onboarding-theme-first-run"]) {
      const p = pane(name);
      expect(claudeThemePickerActive(p), name).toBe(true);
      expect(runtime(p), name).toEqual([expect.stringContaining("theme picker")]);
      expect(startup(p).map(d => d.keys), name).toEqual([["Enter"]]);
    }
  });

  it("the earlier shape still reads: 2.1.347's picker with its 'Syntax theme:' row", () => {
    expect(claudeThemePickerActive(old("claude-2.1.347-onboarding-theme"))).toBe(true);
  });

  it("only that hint: any other row under the picker still makes it not the picker", () => {
    const p = pane("onboarding-theme").replace("ctrl+t to disable highlighting", "ctrl+t to disable highlighting · something new");
    expect(claudeThemePickerActive(p)).toBe(false);
  });
});

describe("M-4644: 'Change effort level?' is gone; 'Switch model?' is not", () => {
  it("a warm-cache /effort low sets the level at once, with no confirmation, and nothing acts on the screen", () => {
    const p = pane("effort-typed-no-confirm");
    expect(p).toContain("Set effort level to low");
    expect(p).not.toContain("Change effort level?");
    expect(claudeSwitchDialog(p)).toBeNull();
    expect(runtime(p)).toEqual([]);
  });

  it("the /effort picker reads as before: no switch dialog", () => {
    expect(claudeSwitchDialog(pane("effort-picker"))).toBeNull();
  });

  it("a warm-cache /model opus still shows 'Switch model?', read with its target and cursor and held", () => {
    const p = pane("switch-model");
    expect(claudeSwitchDialog(p)).toEqual({ kind: "model", target: "Opus 5.5", cursor: 1 });
    expect(runtime(p)).toEqual([expect.stringContaining("model/effort switch confirmation")]);
  });
});

describe("Claude Code 2.1.348: the cold-resume prompt, live (real panes)", () => {
  for (const name of ["cold-resume-live-lookup", "cold-resume-live-nolookup", "cold-resume-live-summary-lookup", "cold-resume-live-summary-lookup-80", "cold-resume-live-fern"]) {
    it(`${name}: answered with Escape at startup and at runtime`, () => {
      const p = pane(name);
      expect(p).toContain("Claude Code v2.1.348");
      expect(p).toContain("Resume this conversation?");
      expect(startup(p).map(d => d.keys)).toEqual([["Escape"]]);
      expect(acting(backend.getRuntimeDialogs(), p).map(d => d.keys)).toEqual([["Escape"]]);
    });
  }
  it("after the Escape: the conversation is back, no dialog is left and the composer is ready", () => {
    const after = pane("cold-resume-live-after-escape");
    expect(after).toContain("BIG hello");
    expect(startup(after)).toEqual([]);
    expect(runtime(after)).toEqual([]);
    expect(backend.getReadyPattern().test(after)).toBe(true);
  });
});

describe("M-4644: 'Continue this conversation?' (2.1.348's second cold-cache prompt, never seen live) is held, never answered", () => {
  // Built from the live 2.1.348 prompt by swapping in the second prompt's title, body and option from 2.1.348's strings. Its
  // real layout and keys are unknown, which is exactly why it must only ever be held.
  const live = pane("cold-resume-live-lookup");
  const cont = live
    .replace("Resume this conversation?", "Continue this conversation?")
    .replace(/This conversation has been inactive for .*$/m, "  This conversation has been inactive for 3h 1m, so to continue, Claude has to re-read all 180k tokens. That will use about 18% of your 5-hour usage limit.")
    .replace(/2\. Start a new conversation.*$/m, "2. Compact, then continue  Usually uses some of your limit now, less later");

  it("the built pane carries the new title and none of the old", () => {
    expect(cont).toContain("Continue this conversation?");
    expect(cont).not.toContain("Resume this conversation?");
  });

  it("titled but never exact: held at start-up and at runtime, no key sent", () => {
    expect(claudeColdResumePromptState(cont)).toEqual({ titled: true, exact: false });
    for (const table of [backend.getStartupDialogs(), backend.getRuntimeDialogs()]) {
      const hit = acting(table, cont);
      expect(hit.map(d => d.description)).toEqual([expect.stringContaining("unrecognised shape")]);
      expect(hit.flatMap(d => d.keys ?? [])).toEqual([]);
    }
  });

  it("even with the old prompt's exact body and options under it, the new title is never answered", () => {
    const swapped = live.replace("Resume this conversation?", "Continue this conversation?");
    expect(claudeColdResumePromptState(swapped)).toEqual({ titled: true, exact: false });
    expect(startup(swapped).flatMap(d => d.keys ?? [])).toEqual([]);
  });

  it("quoted in the transcript above the live composer: neither answered nor held", () => {
    const quoted = pane("after-turn").replace("❯ hello", "  Continue this conversation?\n❯ hello");
    expect(quoted).toMatch(/^  Continue this conversation\?$/m);
    expect(claudeColdResumePromptState(quoted).titled).toBe(false);
    expect(startup(quoted)).toEqual([]);
  });
});
