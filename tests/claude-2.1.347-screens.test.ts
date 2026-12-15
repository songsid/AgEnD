/**
 * Claude Code 2.1.347 audit (M-4594; the daily upstream watch's MAJOR for 2.1.346 → 2.1.347, hard=4; the host had already
 * self-updated to it and 25 Claude agents ran it with no readiness warning). The screens AgEnD acts on, captured from the
 * real 2.1.347 binary (sha256 4e4eea99…, byte-identical to the host's) with the audit rig
 * (scripts/manual/claude-version-audit, OLD=346 NEW=347): an isolated HOME, a private tmux socket, a local Anthropic mock,
 * most through the production writeConfig + buildCommand. Every pass1, m4447 and sign-in screen was captured from 2.1.346
 * the same way, and the production predicates read both versions alike (27 + 17 screens, sign-in identical).
 *
 * One detector change: the auto-mode nudge ("Make auto mode your default permission mode?") now paints its own footer,
 * "enter to confirm · esc to decline", under its two options. The strict reader did not read past it, so the nudge was only
 * held ("unrecognised shape") instead of answered with Down then Enter on "No, keep manual mode". The footer is read past
 * now, as the "↑/↓ to choose · Esc to cancel" one already was.
 *
 * The precheck's flags, read: the literal "Esc to cancel" (1 → 0) was /ship prose, not a footer; "Continue the task
 * without browser tools (" is a model-facing tool result (Claude in Chrome setup), not a screen, and was already in 2.1.346;
 * "No, cancel login", the cloud prompt and the "No, keep …" options have the same counts. The trust dialog's prose gains
 * "Files here can run code and change settings without asking." (read by nothing). The cold-resume prompt, live
 * (live.mts 347-lookup, 347-nolookup, 347-summary-lookup, 347-summary-noidle): 4/4 PASS.
 * Provenance: the "2.1.346 → 2.1.347" section of scripts/manual/claude-version-audit/README.md.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ClaudeCodeBackend, claudeAutoModeNudgeState, claudeBackgroundWorkExitActive, claudeLoginScreenActive, readClaudeInputBox } from "../src/backend/claude-code.js";

const pane = (name: string) => readFileSync(new URL(`./fixtures/claude-2.1.347-${name}.pane.txt`, import.meta.url), "utf8");
const old = (name: string) => readFileSync(new URL(`./fixtures/${name}.pane.txt`, import.meta.url), "utf8");
const backend = new ClaudeCodeBackend("/tmp/agend-claude-2.1.347-fixture");
type Dialog = { pattern: RegExp; isActive?: (pane: string) => boolean; description: string; keys?: string[]; holdOnly?: boolean };
const acting = (dialogs: Dialog[], p: string) => dialogs.filter(d => (d.isActive ? d.isActive(p) : d.pattern.test(p)));
const runtime = (p: string) => acting(backend.getRuntimeDialogs(), p).map(d => d.description);
const startup = (p: string) => acting(backend.getStartupDialogs?.() ?? [], p);

describe("Claude Code 2.1.347 screens (real panes)", () => {
  it("are 2.1.347 captures", () => {
    expect(pane("ready-statusline")).toContain("Claude Code v2.1.347");
  });

  it("onboarding: theme picker accepted, sign-in held, security notes continued", () => {
    expect(runtime(pane("onboarding-theme"))).toEqual([expect.stringContaining("theme picker")]);
    expect(runtime(pane("onboarding-login-method"))).toEqual([expect.stringContaining("sign-in screen")]);
    expect(runtime(pane("onboarding-oauth-url"))).toEqual([expect.stringContaining("sign-in screen")]);
    expect(claudeLoginScreenActive(pane("onboarding-oauth-url"))).toBe(true);
    expect(runtime(pane("security-notes"))).toEqual([expect.stringContaining("security notes")]);
  });

  it("the trust dialog of a repository holding the home folder: its new prose line changes nothing", () => {
    const p = pane("trust-home-repo");
    expect(p).toContain("Files here can run code and change settings without asking.");
    expect(runtime(p)).toEqual(expect.arrayContaining([expect.stringContaining("workspace trust dialog")]));
  });

  it("the ready composer (production statusline) shows no dialog or spinner", () => {
    for (const name of ["ready-statusline", "after-turn"]) {
      const p = pane(name);
      expect(backend.getReadyPattern().test(p), name).toBe(true);
      expect(backend.getBusyPattern().test(p), name).toBe(false);
      expect(runtime(p), name).toEqual([]);
    }
  });

  it("a running turn is busy by its spinner, with and without the statusline", () => {
    expect(backend.getBusyPattern().test(pane("busy-statusline"))).toBe(true);
    expect(backend.getBusyPattern().test(pane("busy-no-statusline"))).toBe(true);
  });

  it("the input box (#1200) and the native queue (#1169) read as in 2.1.346", () => {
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

  it("read by nothing, as in 2.1.346: the --add-dir dialog, the Read-outside prompt (M-4450), /teleport, the usage-limit pause", () => {
    for (const name of ["add-dir-dialog", "read-outside-prompt", "teleport-api-key", "teleport-loading", "usage-limit-pause"]) {
      expect(acting(backend.getRuntimeDialogs(), pane(name)).flatMap(d => d.keys ?? []), name).toEqual([]);
    }
  });
});

describe("M-4594: the auto-mode nudge's own footer (new in this capture: 'enter to confirm · esc to decline')", () => {
  const keysOf = (p: string) => [...new Set([...startup(p), ...acting(backend.getRuntimeDialogs(), p)].map(d => JSON.stringify(d.keys)))];

  it("the capture: the two options, a blank row, then the footer as the dialog's last row", () => {
    const p = pane("auto-nudge");
    expect(p).toMatch(/^  ❯ Yes, set auto mode as my default permission mode\n    No, keep manual mode\n\n  enter to confirm · esc to decline\s*$/m);
  });

  it("on Yes: read with its cursor, and moved down to 'No, keep manual mode' — never held as an unknown shape", () => {
    const p = pane("auto-nudge");
    expect(claudeAutoModeNudgeState(p)).toEqual({ active: true, cursor: "yes" });
    expect(keysOf(p)).toEqual([JSON.stringify(["Down"])]);
    expect(runtime(p).some(d => d.includes("unrecognised shape"))).toBe(false);
  });

  it("after Down, on No: confirmed with Enter (the permission mode stays as launched)", () => {
    const p = pane("auto-nudge-down");
    expect(claudeAutoModeNudgeState(p)).toEqual({ active: true, cursor: "no" });
    expect(keysOf(p)).toEqual([JSON.stringify(["Enter"])]);
  });

  it("answered: gone, the composer ready", () => {
    const p = pane("auto-nudge-answered");
    expect(claudeAutoModeNudgeState(p).active).toBe(false);
    expect(runtime(p)).toEqual([]);
  });

  it("the same at start-up in a long folder (mcpcut-start)", () => {
    expect(claudeAutoModeNudgeState(pane("mcpcut-start"))).toEqual({ active: true, cursor: "yes" });
  });

  it("the earlier shapes still read: 2.1.334's nudge with no footer", () => {
    expect(claudeAutoModeNudgeState(old("claude-2.1.334-auto-nudge"))).toEqual({ active: true, cursor: "yes" });
  });

  it("only that footer: any other row after the options is still not the strict shape (held, never answered)", () => {
    const p = pane("auto-nudge").replace("enter to confirm · esc to decline", "enter to confirm · esc to decline · something new");
    expect(claudeAutoModeNudgeState(p).active).toBe(false);
    expect(runtime(p).some(d => d.includes("unrecognised shape"))).toBe(true);
  });

  it("Auto mode behind a gateway and the cut MCP tool prompt are read as before (held for a person)", () => {
    expect(runtime(pane("auto-gateway"))).toEqual([expect.stringContaining("Auto mode can't check actions")]);
    for (const name of ["mcp-tool-prompt-3opt-cut", "mcp-tool-prompt-3opt-cut-down"]) {
      expect(runtime(pane(name)), name).toEqual([expect.stringContaining("MCP tool permission")]);
    }
  });
});

describe("Claude Code 2.1.347: the cold-resume prompt, live (real panes)", () => {
  for (const name of ["cold-resume-live-lookup", "cold-resume-live-nolookup", "cold-resume-live-summary-lookup"]) {
    it(`${name}: answered with Escape at startup and at runtime`, () => {
      const p = pane(name);
      expect(p).toContain("Claude Code v2.1.347");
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
