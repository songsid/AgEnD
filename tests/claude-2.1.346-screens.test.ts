/**
 * Claude Code 2.1.346 audit (M-4447; the daily upstream watch's MAJOR for 2.1.341 → 2.1.346, hard=7; the host had already
 * self-updated to it; it continues M-4414). The screens AgEnD acts on, captured from the real 2.1.346 binary (sha256
 * b76dfbed…, byte-identical to the host's) with the audit rig (scripts/manual/claude-version-audit, OLD=341 NEW=346): an
 * isolated HOME, a private tmux socket, a local Anthropic mock, most through the production writeConfig + buildCommand.
 * Every screen was captured from 2.1.341 the same way (113 captures each), and the production predicates read both
 * versions alike (132-danger-fast aside, the known instant-key race; danger-probe declined 16/16 on each).
 *
 * No detector change. What 2.1.346 changed on screen is read by nothing in AgEnD: the context-limit error's wording,
 * " · ← for agents" after the permission-mode footer, and an "◐ <effort> · /effort" marker above the input box (the box's
 * footer rows are unchanged). The precheck's new strings are screens 2.1.341 already had, captured live here on both
 * versions: the trust dialog of a repository that holds the home folder, the --add-dir dialog ("Your answer holds for this
 * session"), the "Read file" prompt's "Yes, allow reading from …" (no card: M-4450), the usage-limit pause, /teleport.
 * The cold-resume prompt, live (live.mts 346-lookup, 346-nolookup, 346-summary-lookup, 346-summary-noidle, with 341
 * controls): 6/6 PASS.
 * Provenance: the "2.1.341 → 2.1.346" section of scripts/manual/claude-version-audit/README.md.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  ClaudeCodeBackend,
  claudeSwitchDialog,
  claudeLoginScreenActive,
  claudeBackgroundWorkExitActive,
  claudeBashPermissionActive,
  claudeDangerousCommandPromptState,
  claudeMcpToolPrompt,
  readClaudeInputBox,
} from "../src/backend/claude-code.js";
import { claudeUsageCreditsPrompt } from "../src/backend/claude-usage-credits.js";
import { CLAUDE_MODEL_USAGE_LIMIT, CLAUDE_USAGE_LIMIT_PAUSE } from "../src/backend/claude-transcript-errors.js";
import { t } from "../src/locale.js";

const pane = (name: string) => readFileSync(new URL(`./fixtures/claude-2.1.346-${name}.pane.txt`, import.meta.url), "utf8");
const backend = new ClaudeCodeBackend("/tmp/agend-claude-2.1.346-fixture");
type Dialog = { pattern: RegExp; isActive?: (pane: string) => boolean; description: string };
const hits = (dialogs: Dialog[], p: string) => dialogs.filter(d => (d.isActive ? d.isActive(p) : d.pattern.test(p))).map(d => d.description);
const runtime = (p: string) => hits(backend.getRuntimeDialogs(), p);
const errors = (p: string) => backend.getErrorPatterns().filter(e => e.pattern.test(p)).map(e => e.type);
/** The live retry entries (inProgress) that read a pane, with the notice each would send — the row they matched, not just a type. */
const retrying = (p: string) => backend.getErrorPatterns().filter(e => e.inProgress).flatMap(e => {
  const m = p.match(e.pattern);
  return m ? [{ type: e.type, action: e.action, notice: e.formatMessage ? e.formatMessage(m) : e.message }] : [];
});
/** The entries of one table that would act on a pane. */
const acting = (dialogs: Array<Dialog & { keys?: string[] }>, p: string) => dialogs.filter(d => (d.isActive ? d.isActive(p) : d.pattern.test(p)));

describe("Claude Code 2.1.346 screens (real panes)", () => {
  it("are 2.1.346 captures", () => {
    expect(pane("ready-statusline")).toContain("Claude Code v2.1.346");
  });

  it("onboarding: theme picker accepted, sign-in held, security notes continued", () => {
    expect(runtime(pane("onboarding-theme"))).toEqual([expect.stringContaining("theme picker")]);
    expect(runtime(pane("onboarding-login-method"))).toEqual([expect.stringContaining("sign-in screen")]);
    expect(runtime(pane("onboarding-oauth-url"))).toEqual([expect.stringContaining("sign-in screen")]);
    expect(runtime(pane("security-notes"))).toEqual([expect.stringContaining("security notes")]);
  });

  it("the workspace trust dialog is recognised as before", () => {
    expect(runtime(pane("trust-dialog"))).toEqual(expect.arrayContaining([expect.stringContaining("workspace trust dialog")]));
  });

  it("the ready composer (production statusline) shows no dialog, error or spinner", () => {
    for (const name of ["ready-statusline", "after-turn", "resumed"]) {
      const p = pane(name);
      expect(backend.getReadyPattern().test(p), name).toBe(true);
      expect(backend.getBusyPattern().test(p), name).toBe(false);
      expect(runtime(p), name).toEqual([]);
    }
    expect(errors(pane("ready-statusline"))).toEqual([]);
  });

  it("a running turn is busy by its spinner — the slot, never the footer (#1239): 2.1.346 shows `esc to interrupt` under the statusline too (as 2.1.326)", () => {
    expect(backend.getBusyPattern().test(pane("busy-statusline"))).toBe(true);
    expect(backend.getBusyPattern().test(pane("busy-no-statusline"))).toBe(true);
    expect(pane("busy-statusline")).toMatch(/^  ok\n  ⏵⏵ bypass permissions on \(shift\+tab to cycle\) · esc to interrupt$/m);
    expect(pane("busy-no-statusline")).toContain("esc to interrupt");
  });

  it("the input box (#1200): empty, holding a paste, a collapsed paste, a three-line paste shown in full", () => {
    expect(readClaudeInputBox(pane("ready-statusline"))).toEqual({ text: "", collapsedPastes: 0 });
    expect(readClaudeInputBox(pane("busy-pasted"))).toEqual({ text: "queued while busy MARKQ", collapsedPastes: 0 });
    expect(readClaudeInputBox(pane("paste-placeholder"))).toEqual({ text: "[Pasted text #1 +4 lines]", collapsedPastes: 1 });
    expect(readClaudeInputBox(pane("paste-expanded-same-words"))).toEqual({
      text: "same words start this paste\nmiddle line\nend with same words start this paste", collapsedPastes: 0,
    });
  });

  it("the native queue (#1169): a message submitted mid-turn is queued, read as such (since 2.1.326 its marker is a `⎿ Queued ·` row)", () => {
    const p = pane("busy-queued");
    expect(p).toMatch(/^  ⎿  Queued · ctrl\+x ctrl\+s to send now$/m);
    expect(readClaudeInputBox(p)).toEqual({ text: "", collapsedPastes: 0, queued: true });
    expect(backend.getBusyPattern().test(p)).toBe(true);
  });

  it("errors: the live 429/500/401 retry row is the one read — status, attempt, action — not the 529 above it", () => {
    // The 500 and 401 frames also hold the earlier turn's repeated-529 line (scrollback), which matches a rate_limit
    // entry on its own; only the live retry entry reading the live row proves the retry is recognised.
    expect(retrying(pane("error-429-retrying-statusline"))).toEqual([{ type: "rate_limit", action: "notify",
      notice: "Claude API returned 429 — Claude Code is retrying automatically (attempt 5/10)" }]);
    expect(retrying(pane("error-500-retrying-statusline"))).toEqual([{ type: "rate_limit", action: "notify",
      notice: "Claude API returned 500 — Claude Code is retrying automatically (attempt 5/10)" }]);
    expect(retrying(pane("error-401-retrying-statusline"))).toEqual([{ type: "config_error", action: "notify",
      notice: "Claude API returned 401 — Claude Code is retrying (attempt 5/10); check the credentials" }]);
  });

  it("errors: the repeated 529 notifies; not logged in pauses as an auth error", () => {
    const final529 = backend.getErrorPatterns().filter(e => !e.inProgress && e.pattern.test(pane("error-529-repeated")));
    expect(final529.map(e => `${e.type}/${e.action}/${e.message}`)).toContain("rate_limit/notify/API overloaded");
    expect(retrying(pane("error-529-repeated"))).toEqual([]);
    const auth = backend.getErrorPatterns().filter(e => e.pattern.test(pane("not-logged-in")));
    expect(auth.map(e => `${e.type}/${e.action}`)).toEqual(["auth_error/pause"]);
  });

  it("the Bypass Permissions warning is answered stepwise: Down on 'No, exit', Enter only on 'Yes, I accept'", () => {
    const onDecline = pane("bypass-dialog");
    const onAccept = pane("bypass-dialog-cursor-accept");
    expect(onDecline).toContain("❯ No, exit");
    expect(onAccept).toContain("❯ Yes, I accept");
    for (const table of [backend.getStartupDialogs(), backend.getRuntimeDialogs()]) {
      const bypass = (p: string) => acting(table, p).filter(d => d.description.startsWith("Claude Bypass Permissions warning"));
      expect(bypass(onDecline).map(d => d.keys)).toEqual([["Down"]]);
      expect(bypass(onAccept).map(d => d.keys)).toEqual([["Enter"]]);
    }
    const accepted = pane("bypass-accepted");
    expect(accepted).toContain("bypass permissions on");
    expect(runtime(accepted)).toEqual([]);
    expect(backend.getReadyPattern().test(accepted)).toBe(true);
  });

  it("the dangerous-rm prompt in bypass mode is declined; the native Bash permission is held, never answered", () => {
    const danger = pane("bypass-dangerous-rm-prompt");
    expect(claudeDangerousCommandPromptState(danger)).toEqual({ active: true, cursor: "yes" });
    expect(acting(backend.getRuntimeDialogs(), danger).map(d => [d.description, d.keys])).toEqual([
      ["Claude dangerous-command prompt — select No", ["Down"]],
    ]);
    const perm = pane("bash-permission-prompt");
    expect(claudeBashPermissionActive(perm)).toBe(true);
    expect(acting(backend.getRuntimeDialogs(), perm).map(d => [d.description, d.keys])).toEqual([
      ["Claude Bash permission — waiting for a human choice, never auto-approving", []],
    ]);
  });

  it("unanswered by design, as before (claude-dialogs-1074's documented gap): the API-key dialog (MCP approval: 2.1.329's fixture)", () => {
    // No table presses Enter on it; the screen's default is the safe choice.
    expect(pane("api-key-dialog")).toContain("❯ No (recommended)");
    for (const name of ["api-key-dialog"]) {
      for (const table of [backend.getStartupDialogs(), backend.getRuntimeDialogs()]) {
        expect(acting(table, pane(name)).flatMap(d => d.keys ?? []), name).not.toContain("Enter");
      }
    }
  });

  it("the Background work exit prompt is held, never answered, and blocks the quit (#1217)", () => {
    const p = pane("background-work-exit");
    expect(claudeBackgroundWorkExitActive(p)).toBe(true);
    expect(backend.quitBlockedByDialog(p)).toBe(true);
    // #1436 review: the entry that sees it presses nothing and only holds.
    const held = acting(backend.getRuntimeDialogs(), p) as Array<Dialog & { keys?: string[]; holdOnly?: boolean }>;
    expect(held.map(d => [d.keys, d.holdOnly])).toEqual([[[], true]]);
  });

  it("--continue with nothing to continue says so in the words resumeMissingPattern knows", () => {
    expect(backend.resumeMissingPattern().test(pane("continue-no-conversation"))).toBe(true);
  });
});

describe("Claude Code 2.1.346: keys sent the instant a dialog paints (real panes)", () => {
  it("keys sent the instant the trust dialog paints may be dropped (this run: on 2.1.341 and 2.1.346 alike): the dialog is still up, cursor on 'No, exit', and AgEnD's next poll sends Down", () => {
    // AgEnD answers it a step at a time (Down; read the cursor again; Enter only on 'Yes'), so a dropped key costs one poll.
    const p = pane("trust-keys-dropped");
    expect(p).toMatch(/^ ❯ No, exit$/m);
    expect(p).toMatch(/^   Yes, I trust this folder$/m);
    const trust = acting(backend.getStartupDialogs(), p).filter(d => d.description.includes("workspace trust dialog"));
    expect(trust.map(d => d.keys)).toEqual([["Down"]]);
  });

  it("2.1.304 declined an instant Down+Enter on the dangerous-command menu; 2.1.306 through 2.1.346 move to No and drop the Enter (danger-probe: 2.1.341 and 2.1.346 the same, 4/4 each)", () => {
    const old = readFileSync(new URL("./fixtures/claude-2.1.304-danger-down-enter-instant.pane.txt", import.meta.url), "utf8");
    expect(old).toContain("Interrupted · What should Claude do instead?");
    expect(claudeDangerousCommandPromptState(old).active).toBe(false);
    const now = pane("danger-enter-swallowed");
    expect(claudeDangerousCommandPromptState(now)).toEqual({ active: true, cursor: "no" });
  });

  it("the menu left on No is confirmed by the next poll with Enter — never Down again", () => {
    expect(acting(backend.getRuntimeDialogs(), pane("danger-enter-swallowed")).map(d => [d.description, d.keys])).toEqual([
      ["Claude dangerous-command prompt — confirm No", ["Enter"]],
    ]);
  });

  it("at AgEnD's cadence (Down, 200 ms, Enter) the command was declined: no prompt left, the composer ready", () => {
    const p = pane("danger-agend-timing-rejected");
    expect(p).toContain("Interrupted · What should Claude do instead?");
    expect(claudeDangerousCommandPromptState(p).active).toBe(false);
    expect(runtime(p)).toEqual([]);
    expect(backend.getReadyPattern().test(p)).toBe(true);
  });
});

describe("Claude Code 2.1.346: API 400 errors (real panes)", () => {
  it("the context-limit 400 paints 'Prompt is too long' and leaves the composer ready; no AgEnD error pattern reads it", () => {
    const p = pane("prompt-too-long");
    expect(p).toContain("Prompt is too long · the request is ~213487 tokens (limit 200000)");
    expect(errors(p)).toEqual([]);
    expect(runtime(p)).toEqual([]);
    expect(backend.getReadyPattern().test(p)).toBe(true);
    expect(backend.getBusyPattern().test(p)).toBe(false);
  });

  it("another 400 keeps its own text, not 'prompt is too long', and matches no error pattern", () => {
    const p = pane("api-error-400");
    expect(p).toContain("∷ API Error: 400 messages.1.content.0: unexpected field mock_probe");
    expect(p).not.toMatch(/prompt is too long/i);
    expect(errors(p)).toEqual([]);
    expect(backend.getReadyPattern().test(p)).toBe(true);
  });
});

describe("2.1.346: the auto-deny countdown is never part of the request", () => {
  const prompt = pane("bypass-dangerous-rm-prompt");
  const identity = (p: string) => backend.getRuntimeDialogs()
    .filter(d => (d.isActive ? d.isActive(p) : d.pattern.test(p)))
    .map(d => d.requestIdentity?.(p))[0];
  it("the capture shows the new words with a ticking M:SS", () => {
    expect(prompt).toMatch(/Claude Code will automatically block this request in \d+:\d\d, to avoid holding up an unattended session/);
  });
  it("the identity is the same whatever the countdown reads (M:SS, or the 'about N minutes' form)", () => {
    const at = (when: string) => prompt.replace(/(automatically block this request in )\d+:\d\d/, `$1${when}`);
    const base = identity(prompt);
    expect(base).toBeTruthy();
    expect(base).not.toContain("automatically");
    for (const when of ["1:54", "0:07", "about 2 minutes", "about 30 seconds"]) expect(identity(at(when))).toBe(base);
  });
  it("a command that merely quotes those words is part of the request: two such commands are two requests (#2885 review)", () => {
    const quoting = (path: string) => prompt.replace(/bash -c 'rm -rf "\$\(echo \/tmp\/agend-safe-probe\)"\/\*'/g, `rg 'Claude Code will automatically block this request in ' ${path}`);
    const a = quoting("src/backend/claude-code.ts"), b = quoting("tests/claude-2.1.346-screens.test.ts");
    expect(a).not.toBe(prompt);
    expect(identity(a)).toContain("rg 'Claude Code will automatically block this request in ' src/backend/claude-code.ts");
    expect(identity(a)).not.toBe(identity(b));
    // …while the countdown row itself still ticks out of it.
    expect(identity(a.replace(/(⚠ Claude Code will automatically block this request in )\d+:\d\d/, "$10:03"))).toBe(identity(a));
  });
  it("the countdown row wrapped by a narrow pane (its tail on the next row) is still left out", () => {
    const wrapped = (when: string) => prompt.replace(/(⚠ Claude Code will automatically block this request in )\d+:\d\d, to avoid holding up an unattended session/, `$1${when}\n   , to avoid holding up an unattended session`);
    expect(identity(wrapped("1:20"))).toBe(identity(wrapped("1:19")));
  });
  it("the 2.1.312 wording is still left out too", () => {
    const old = readFileSync(new URL("./fixtures/claude-2.1.312-bypass-dangerous-rm-prompt.pane.txt", import.meta.url), "utf8");
    const id = identity(old);
    expect(id).not.toContain("automatically");
    expect(identity(old.replace(/(automatically deny this request in )\d+:\d\d/, "$10:01"))).toBe(id);
  });
});

describe("Claude Code 2.1.346: the cold-resume prompt, live (real panes)", () => {
  // cold-resume/live.mts 340-lookup and 339-nolookup: the two-option prompt (no "Resume from summary" row since 2.1.331);
  // AgEnD's real startup scan answered each with Escape (resume, history kept, nothing compacted).
  const after = pane("cold-resume-live-after-escape");
  const startup = (p: string) => (backend.getStartupDialogs?.() ?? []).filter(d => (d.isActive ? d.isActive(p) : d.pattern.test(p)));
  for (const name of ["cold-resume-live-lookup", "cold-resume-live-nolookup"]) {
    it(`${name}: two options, no summary row, answered with Escape at startup and at runtime`, () => {
      const prompt = pane(name);
      expect(prompt).toContain("Claude Code v2.1.346");
      expect(prompt).toMatch(/^  ❯ 1\. Resume$/m);
      expect(prompt).not.toContain("Resume from summary");
      expect(startup(prompt).map(d => d.keys)).toEqual([["Escape"]]);
      expect(acting(backend.getRuntimeDialogs(), prompt).map(d => d.keys)).toEqual([["Escape"]]);
    });
  }
  it("after the Escape: the conversation is back, no dialog is left and the composer is ready", () => {
    expect(after).toContain("BIG hello");
    expect(startup(after)).toEqual([]);
    expect(runtime(after)).toEqual([]);
    expect(backend.getReadyPattern().test(after)).toBe(true);
  });
  it("under tengu_eager_brooks, 2.1.346 shows the prompt again (2.1.331 to 2.1.334 compacted on their own): answered with Escape", () => {
    // live.mts 340-summary-lookup: dialog seen, keys [Escape], one session, nothing compacted, history kept.
    const p = pane("cold-resume-flag-dialog");
    expect(p).toContain("Resume this conversation?");
    expect(p).not.toContain("Conversation compacted");
    expect(startup(p).map(d => d.keys)).toEqual([["Escape"]]);
  });
});

describe("Claude Code 2.1.346 sign-in screens", () => {
  const signIn = (p: string) => runtime(p).filter(d => d.includes("sign-in screen"));
  it("the OAuth URL screen (2.1.346: the paste field is a bare `>` row, no box) is the sign-in: held, delivery blocked", () => {
    const p = pane("onboarding-oauth-url");
    expect(p).toMatch(/^ Browser didn't open\? Use the URL below to sign in/m);
    expect(p).toMatch(/^ Paste code here if prompted\n >$/m);
    expect(p).not.toMatch(/[╭╰]/);
    expect(p).toMatch(/^ esc to go back$/m);
    expect(claudeLoginScreenActive(p)).toBe(true);
    expect(signIn(p)).toHaveLength(1);
  });
  it("…but only with the URL above it: a lone paste field is not a sign-in", () => {
    const p = pane("onboarding-oauth-url").split("\n").filter(r => !/Browser didn't open|oauth|^[0-9A-Za-z%&=_.-]+$|^m%2F|^3A/.test(r)).join("\n");
    expect(claudeLoginScreenActive(p)).toBe(false);
  });
});

describe("Claude Code 2.1.346: the API-retry row (production launch, with the statusline)", () => {
  const rows = ["error-429-retrying-statusline", "error-401-retrying-statusline", "error-500-retrying-statusline", "error-429-retrying-no-wait"];
  it("are the lower-case rows of 2.1.326, each busy", () => {
    for (const name of rows) {
      expect(pane(name), name).toMatch(/^✻ .* · retrying(?: in \d+s|…) · attempt \d+\/10$/m);
      expect(backend.getBusyPattern().test(pane(name)), name).toBe(true);
    }
  });
  it("the no-wait form (the real 429 frame, its wait replaced) sends the 429's", () => {
    expect(retrying(pane("error-429-retrying-no-wait"))).toEqual([{ type: "rate_limit", action: "notify",
      notice: "Claude API returned 429 — Claude Code is retrying automatically (attempt 5/10)" }]);
  });
});

describe("Claude Code 2.1.346: the model switch confirmation (#1690) and the arrow keys' stop at No", () => {
  it("\"Switch model?\" is read with its target and cursor; its key-hint footer does not hide it", () => {
    const p = pane("switch-model-opus");
    expect(p).toMatch(/^  enter to confirm · esc to cancel$/m);
    expect(claudeSwitchDialog(p)).toEqual({ kind: "model", target: "Opus 5.5", cursor: 1 });
  });
  it("it is held for every delivery, never answered by the scanner (AgEnD's own /model answers it on a verified cursor)", () => {
    const held = acting(backend.getRuntimeDialogs(), pane("switch-model-opus")) as Array<Dialog & { keys?: string[]; holdOnly?: boolean; blocksDelivery?: boolean }>;
    expect(held.map(d => [d.keys, d.holdOnly, d.blocksDelivery])).toEqual([[[], true, true]]);
  });
  it("the Bash permission prompt with the cursor on No (after Down past the last row) is still held, never answered", () => {
    const p = pane("bash-permission-down-past-end");
    expect(p).toMatch(/^ ❯ 4\. No$/m);
    expect(claudeBashPermissionActive(p)).toBe(true);
    expect(acting(backend.getRuntimeDialogs(), p).map(d => [d.description, d.keys])).toEqual([
      ["Claude Bash permission — waiting for a human choice, never auto-approving", []],
    ]);
  });
});

describe("Claude Code 2.1.346: the trust dialog names where a folder's hooks are declared (as since 2.1.329)", () => {
  it("shows the hooks line for a folder whose .claude/settings.json declares a hook, at 160 and 80 columns", () => {
    expect(pane("trust-hooks")).toMatch(/^ ⚠ This folder configures hooks that can run commands without asking, declared in \.claude\/settings\.json$/m);
    expect(pane("trust-hooks-80")).toMatch(/^ ⚠ This folder configures hooks that can run commands without asking, declared$/m);
  });
  it("is still the workspace trust dialog, read and answered exactly as the plain one (cursor on 'No, exit': Down)", () => {
    for (const name of ["trust-hooks", "trust-hooks-80"]) {
      const startup = acting(backend.getStartupDialogs() as Array<Dialog & { keys?: string[] }>, pane(name));
      const plain = acting(backend.getStartupDialogs() as Array<Dialog & { keys?: string[] }>, pane("trust-dialog"));
      expect(startup.map(d => [d.description, d.keys]), name).toEqual(plain.map(d => [d.description, d.keys]));
      expect(startup.map(d => d.description)[0], name).toContain("workspace trust dialog");
      expect(runtime(pane(name)), name).toEqual(runtime(pane("trust-dialog")));
    }
  });
});

describe("Claude Code 2.1.346: the project MCP approval's footer says esc to reject (2.1.332's Esc to reject, lower case since 2.1.346)", () => {
  it("is read as 2.1.332 read it: no AgEnD entry answers or holds it (unanswered by design; its default is Continue without)", () => {
    const p = pane("mcp-approval");
    expect(p).toMatch(/^  New MCP server found in this project: probe$/m);
    expect(p).toMatch(/^  ❯ Continue without using this MCP server$/m);
    expect(p).toMatch(/^  enter to confirm · esc to reject$/m);
    expect(p).not.toMatch(/esc to cancel/i);
    expect(runtime(p)).toEqual([]);
    expect(errors(p)).toEqual([]);
  });
});

describe("M-4285: 2.1.346 asks before every mv under acceptEdits, with a command-prefix rule as option 2", () => {
  const mv = pane("mv-accept-edits-prompt");
  it("the capture: the Bash permission prompt for `mv`, option 2 'Yes, and don’t ask again for: mv *'", () => {
    // Launched with --permission-mode acceptEdits (mv-accept-edits.sh); the prompt covers the mode footer.
    expect(mv).toContain("Claude Code v2.1.346");
    expect(mv).toMatch(/^ mv mv-probe-a\.txt mv-probe-b\.txt$/m);
    expect(mv).toMatch(/^   2\. Yes, and don’t ask again for: mv \*$/m);
  });
  it("is held for a person, never answered: on its first row and with the cursor on No", () => {
    expect(claudeBashPermissionActive(mv)).toBe(true);
    expect(acting(backend.getRuntimeDialogs(), mv).map(d => [d.description, d.keys])).toEqual([
      ["Claude Bash permission — waiting for a human choice, never auto-approving", []],
    ]);
    const onNo = mv.replace(" ❯ 1. Yes\n", "   1. Yes\n").replace("   4. No\n", " ❯ 4. No\n");
    expect(onNo).not.toBe(mv);
    expect(claudeBashPermissionActive(onNo)).toBe(true);
  });
  it("the rule reads with a straight apostrophe too, but option 2 must still name a rule", () => {
    expect(claudeBashPermissionActive(mv.replace("don’t", "don't"))).toBe(true);
    expect(claudeBashPermissionActive(mv.replace("don’t ask again for: mv *", "don’t ask again for:"))).toBe(false);
    expect(claudeBashPermissionActive(mv.replace("Yes, and don’t ask again for: mv *", "Yes, and something else"))).toBe(false);
  });
  it("the folder-access option 2 is still read (the 2.1.346 Bash permission capture)", () => {
    expect(pane("bash-permission-prompt")).toMatch(/2\. Yes, and always allow access to .+ from this project/);
    expect(claudeBashPermissionActive(pane("bash-permission-prompt"))).toBe(true);
  });
});

describe("M-4290: the Bash permission prompt with auto mode off (three options, captured from 2.1.346)", () => {
  // Captured in a --network none container against a mock Messages API, project settings
  // { permissions: { defaultMode: "default", disableAutoMode: "disable" } }: no "switch to auto mode" row, No is option 3.
  const three = pane("bash-permission-3opt");
  it("is the Bash permission card: held for a person, never read as idle", () => {
    expect(three).toMatch(/ 2\. Yes, and always allow access to .+ from this project\n {3}3\. No\n/);
    expect(three).not.toMatch(/switch to auto mode/);
    expect(claudeBashPermissionActive(three)).toBe(true);
    expect(runtime(three)).toEqual(["Claude Bash permission — waiting for a human choice, never auto-approving"]);
  });
  it("with the command-prefix option 2 too", () => {
    expect(claudeBashPermissionActive(three.replace(/Yes, and always allow access to .+ from this project/, "Yes, and don’t ask again for: mkdir *"))).toBe(true);
  });
  it("three options must still be Yes · Yes, and … · No (numbered 1-3), not any three", () => {
    expect(claudeBashPermissionActive(three.replace("   3. No\n", "   3. Yes, and switch to auto mode · auto mode handles these prompts for you\n"))).toBe(false);
    expect(claudeBashPermissionActive(three.replace("   3. No\n", "   4. No\n"))).toBe(false);
    expect(claudeBashPermissionActive(three.replace(" ❯ 1. Yes\n", " ❯ 1. Yes, run it\n"))).toBe(false);
    expect(claudeBashPermissionActive(three.replace("   3. No\n", "   3. No\n   4. No\n"))).toBe(false);
    expect(claudeBashPermissionActive(three.replace("   3. No\n", ""))).toBe(false);
    // Exactly three: a longer list whose last row happens to read "3. No" is not this card.
    expect(claudeBashPermissionActive(three.replace("   3. No\n", "   3. No\n   4. Yes\n   3. No\n"))).toBe(false);
  });
  it("the shell title must be the current card's own: one above the card's opening rule is never borrowed (#5031 review)", () => {
    const rule = three.split("\n").find(row => /^─{20,}$/.test(row))!;
    // Prism's mixed frame: the Bash title moved above the rule, the current card titled Tool use.
    const mixed = three.replace(`${rule}\n Bash command\n`, ` Bash command\n${rule}\n Tool use\n`);
    expect(mixed).not.toBe(three);
    expect(claudeBashPermissionActive(mixed)).toBe(false);
    // An MCP card under a Bash title from an earlier frame neither.
    expect(claudeBashPermissionActive(three.replace(`${rule}\n Bash command\n`, ` Bash command\n${rule}\n Tool use\n   agend - reply (MCP)\n`))).toBe(false);
  });
  it("four options still need the auto-mode row third and No fourth", () => {
    const four = three.replace("   3. No\n", "   3. Yes, and switch to auto mode · auto mode handles these prompts for you\n   4. No\n");
    expect(claudeBashPermissionActive(four)).toBe(true);
    expect(claudeBashPermissionActive(four.replace("   4. No\n", "   3. No\n"))).toBe(false);
    expect(claudeBashPermissionActive(four.replace("Yes, and switch to auto mode · auto mode handles these prompts for you", "Yes, and something else"))).toBe(false);
  });
});

describe("Claude Code 2.1.346: the permission prompts as 2.1.340 drew them (hints' order, the unsent-message wait)", () => {
  it("the MCP tool card is read at 160 and 44 columns, on its first row and after Down", () => {
    for (const name of ["mcp-tool-prompt-160", "mcp-tool-prompt-160-down", "mcp-tool-prompt-44", "mcp-tool-prompt-44-down"]) {
      const p = pane(name);
      expect(claudeMcpToolPrompt(p), name).not.toBeNull();
      expect(runtime(p), name).toEqual([expect.stringContaining("Claude MCP tool permission")]);
    }
  });
  it("a prompt waiting on an unsent message is not a dialog; once the message is sent it is held again", () => {
    for (const name of ["perm-unsent-waiting", "perm-then-paste"]) {
      expect(pane(name), name).toContain("Send or clear your message to answer · ctrl+s to stash");
      expect(runtime(pane(name)), name).toEqual([]);
    }
    for (const name of ["perm-unsent-enter", "perm-then-paste-enter"]) {
      expect(runtime(pane(name)), name).toEqual([expect.stringContaining("Claude Bash permission")]);
    }
    expect(claudeDangerousCommandPromptState(pane("danger-then-paste")).active).toBe(false);
    expect(runtime(pane("danger-then-paste-down-enter"))).toEqual(["Claude dangerous-command prompt — select No"]);
  });
});

describe("M-4285: the usage-credits picker's keep option with and without 2.1.340's period", () => {
  // No account reaches this dialog in the rig: the shape is M-3757's, the labels are the two binaries' own.
  const shape = (keep: string) => [
    "", "  Switch to Fable 5.2?", "", "  Fable 5.2 uses usage credits on your plan.", "",
    `  ❯ ${keep}`, "    Yes, buy usage credits", "", "  Enter to confirm · Esc to cancel", "",
  ].join("\n");
  for (const keep of ["No, keep my current model", "No, keep my current model."]) {
    it(`"${keep}" is the keep choice, first, never billed`, () => {
      const prompt = claudeUsageCreditsPrompt(shape(keep));
      expect(prompt).not.toBeNull();
      expect(prompt!.card.options.map(o => o.role)).toEqual(["keep", "credits"]);
      expect(prompt!.card.options[0]!.usageCredits).toBeUndefined();
      // M-4290 (Fable on #5018): the period form gets the plan subtitle too, as the bare one does.
      expect(prompt!.card.options[0]!.hint).toBe(t("claude.usage_credits.hint_plan"));
    });
  }
  it("a longer label is not the keep choice", () => {
    expect(claudeUsageCreditsPrompt(shape("No, keep my current model for now"))).toBeNull();
  });
});

const old = (name: string) => readFileSync(new URL(`./fixtures/claude-2.1.340-${name}.pane.txt`, import.meta.url), "utf8");
const startupActs = (p: string) => acting(backend.getStartupDialogs() as Array<Dialog & { keys?: string[] }>, p).map(d => [d.description, d.keys]);

describe("M-4359: 2.1.346's lower-case hint rows (lower case since 2.1.341) are read as 2.1.340's capitalised ones", () => {
  // Each pair is the same screen from the same audit step: 2.1.340 capitalised, 2.1.346 lower case.
  const pairs = ["trust-dialog", "bypass-dialog", "bypass-dialog-cursor-accept", "onboarding-oauth-url", "background-work-exit",
    "bash-permission-prompt", "bash-permission-3opt", "mv-accept-edits-prompt", "mcp-tool-prompt-160", "mcp-tool-prompt-44",
    "cold-resume-live-lookup", "switch-model-opus"];
  it("the 2.1.346 captures carry the lower-case row and the 2.1.340 ones the capitalised row", () => {
    for (const name of pairs) {
      expect(pane(name), name).toMatch(/^ +(?:enter to (?:confirm|continue)|esc to go back|tab to amend)\b/m);
      expect(pane(name), name).not.toMatch(/^ +(?:Enter to (?:confirm|continue)|Esc to go back|Tab to amend)\b/m);
      expect(old(name), name).toMatch(/^ +(?:Enter to (?:confirm|continue)|Esc to go back|Tab to amend)\b/m);
    }
  });
  it("every table acts on each 2.1.346 screen exactly as on its 2.1.340 twin, and something acts", () => {
    for (const name of pairs) {
      expect(runtime(pane(name)), name).toEqual(runtime(old(name)));
      expect(startupActs(pane(name)), name).toEqual(startupActs(old(name)));
      expect(runtime(pane(name)).length + startupActs(pane(name)).length, name).toBeGreaterThan(0);
    }
  });
  it("…and a hint row in either case is read the same: swapping the case of a 2.1.346 screen changes nothing", () => {
    const capitalise = (p: string) => p.replace(/^( +)(enter|esc|tab) to /gm, (_m, sp: string, k: string) => `${sp}${k[0]!.toUpperCase()}${k.slice(1)} to `)
      .replace(/ · (enter|esc|tab) to /g, (_m, k: string) => ` · ${k[0]!.toUpperCase()}${k.slice(1)} to `);
    for (const name of pairs) {
      const up = capitalise(pane(name));
      expect(up, name).not.toEqual(pane(name));
      expect(runtime(up), name).toEqual(runtime(pane(name)));
      expect(startupActs(up), name).toEqual(startupActs(pane(name)));
    }
  });
  it("the key word must still be one of the hint keys: another word in front of `to confirm` is not the footer", () => {
    const p = pane("trust-dialog").replace(/^( +)enter to confirm · esc to cancel$/m, "$1center to confirm · esc to cancel");
    expect(p).not.toEqual(pane("trust-dialog"));
    expect(startupActs(p).filter(([d]) => String(d).startsWith("Claude workspace trust dialog — move"))).toEqual([]);
  });
});

describe("M-4359: a new agent in a new folder (2.1.346, the start a fleet restart never shows)", () => {
  it("the trust dialog of an untrusted folder: Down, then Enter on 'Yes, I trust this folder'", () => {
    const p = pane("trust-new-folder");
    expect(p).toMatch(/^ ❯ No, exit$/m);
    expect(p).toMatch(/^ enter to confirm · esc to cancel$/m);
    const acts = startupActs(p);
    expect(acts.map(([d]) => d)[0]).toMatch(/^Claude workspace trust dialog — move the cursor/);
    expect(acts[0]![1]).toEqual(["Down"]);
    const onYes = p.replace(" ❯ No, exit\n   Yes, I trust this folder", "   No, exit\n ❯ Yes, I trust this folder");
    expect(onYes).not.toEqual(p);
    expect(startupActs(onYes).find(([d]) => String(d).startsWith("Claude workspace trust dialog"))?.[1]).toEqual(["Enter"]);
  });
  it("then the Bypass Permissions warning, answered stepwise, and the composer is ready", () => {
    expect(startupActs(pane("bypass-dialog")).filter(([d]) => String(d).startsWith("Claude Bypass")).map(([, k]) => k)).toEqual([["Down"]]);
    expect(startupActs(pane("bypass-dialog-cursor-accept")).filter(([d]) => String(d).startsWith("Claude Bypass")).map(([, k]) => k)).toEqual([["Enter"]]);
    expect(backend.getReadyPattern().test(pane("bypass-accepted"))).toBe(true);
  });
  it("a git worktree (launched untrusted) shows the 2.1.334 repository dialog: Down from No, Enter on Yes (M-5362)", () => {
    for (const name of ["trust-worktree", "trust-worktree-down"]) {
      const p = pane(name);
      expect(p, name).toContain("This folder is part of the repository at:");
      expect(p, name).toMatch(/^ +(?:❯ )?Yes, I trust this folder and its repository$/m);
      const d = backend.getStartupDialogs().find(x => (x.isActive ? x.isActive(p) : x.pattern.test(p)) && x.description.startsWith("Claude workspace trust dialog"));
      expect(d?.keys, name).toEqual([name === "trust-worktree" ? "Down" : "Enter"]);
    }
  });
  it("a folder whose own settings pre-approve a tool asks again: Enter on No, so it runs without those permissions", () => {
    const p = pane("trust-repo-settings");
    expect(p).toMatch(/This folder pre-approves 1 tool permission in \.claude\/settings\.json/);
    expect(p).toMatch(/^ ❯ No, continue without these permissions$/m);
    const d = backend.getStartupDialogs().find(x => (x.isActive ? x.isActive(p) : x.pattern.test(p)) && x.description.startsWith("Claude workspace trust dialog"));
    expect(d).toMatchObject({ keys: ["Enter"], description: expect.stringMatching(/continue without the folder's extra permissions$/) });
  });
});

describe("M-4447: the screens the 2.1.341 → 2.1.346 precheck flagged, live on 2.1.346 (m4447-screens.sh; 2.1.341 the same)", () => {
  const startup = (p: string) => acting(backend.getStartupDialogs(), p).map(d => d.description);
  it("a folder in a repository that holds the home folder: the whole-repository trust dialog, answered Yes", () => {
    const p = pane("trust-home-repo");
    expect(p).toContain("This repository holds your home folder. Saying yes trusts every folder in it");
    expect(p).toMatch(/^ ❯ No, exit$/m);
    expect(p).toMatch(/^   Yes, I trust this folder and its repository$/m);
    // M-5362 (the user's decision): trusted for the person too, by one entry only, and never by a blind key.
    expect(startup(p)).toEqual([expect.stringMatching(/^Claude workspace trust dialog — move the cursor to the trusting answer$/),
      expect.stringMatching(/^Claude trust\/Bypass Permissions screen \(unrecognised shape\) — holding/)]);
    expect(acting(backend.getStartupDialogs(), p).flatMap(d => d.keys ?? [])).toEqual(["Down"]);
    const onYes = p.replace(" ❯ No, exit", "   No, exit").replace("   Yes, I trust this folder and its repository", " ❯ Yes, I trust this folder and its repository");
    expect(acting(backend.getStartupDialogs(), onYes).flatMap(d => d.keys ?? [])).toEqual(["Enter"]);
  });
  it("the --add-dir dialog (\"Your answer holds for this session\"): nothing answers it (AgEnD never passes --add-dir)", () => {
    const p = pane("add-dir-dialog");
    expect(p).toContain("Adding a new directory:");
    expect(p).toContain("Your answer holds for this session.");
    expect(p).toMatch(/^ ❯ No, start without it$/m);
    expect(runtime(p)).toEqual([]);
    expect(startup(p)).toEqual([]);
    expect(readClaudeInputBox(p)).toBeNull();
  });
  it("the \"Read file\" prompt with \"Yes, allow reading from …\": nothing answers it, never Yes (its card: M-4450)", () => {
    const p = pane("read-outside-prompt");
    expect(p).toMatch(/^ ❯ 1\. Yes$/m);
    expect(p).toMatch(/^   2\. Yes, allow reading from \/tmp\/agend-audit\/w\/rox346 during this session$/m);
    expect(acting(backend.getRuntimeDialogs(), p)).toEqual([]);
    expect(startup(p)).toEqual([]);
    expect(readClaudeInputBox(p)).toBeNull();
  });
  it("the usage-limit pause: the transcript's own note is read (its tail is the pane's footer only), the 429 row is not a model's credits", () => {
    const rows = readFileSync(new URL("./fixtures/claude-2.1.346-usage-limit-transcript.jsonl", import.meta.url), "utf8").split("\n").filter(Boolean).map(l => JSON.parse(l));
    const note = rows.find(r => r.type === "system" && r.subtype === "informational");
    expect(CLAUDE_USAGE_LIMIT_PAUSE.exec(note.content)?.[1]).toBe("at 11:46pm");
    const error = rows.find(r => r.isApiErrorMessage);
    expect([error.apiErrorStatus, error.error, CLAUDE_MODEL_USAGE_LIMIT.test(error.message.content[0].text)]).toEqual([429, "rate_limit", false]);
    expect(pane("usage-limit-pause")).toMatch(/Continuing automatically at \S+ · esc to cancel/);
  });
  it("2.1.346's footer (\" · ← for agents\") and effort marker above the box: the input box is read as before", () => {
    const p = pane("prod-first-footer");
    expect(p).toMatch(/⏵⏵ bypass permissions on \(shift\+tab to cycle\) · ← for agents$/m);
    expect(p).toMatch(/◐ medium · \/effort$/m);
    expect(readClaudeInputBox(p)).toEqual({ text: "", collapsedPastes: 0 });
  });
  it("the context-limit error's new wording is read by nothing (noted for a future detector)", () => {
    const p = pane("context-limit");
    expect(p).toContain("Prompt is too long · compacted, but the request is still about 213.5k tokens, over the 200k context limit");
    expect(errors(p)).toEqual(errors(pane("context-limit").replace(/Prompt is too long[^\n]*\n[^\n]*\/clear to start fresh/, "")));
  });
  it("/teleport (which AgEnD never sends): with an API key it says it needs a subscription; on a subscription it loads cloud sessions — nothing acts", () => {
    expect(pane("teleport-api-key")).toContain("/teleport needs a Claude subscription. This session uses ANTHROPIC_API_KEY instead.");
    expect(pane("teleport-loading")).toMatch(/Loading cloud sessions…/);
    for (const name of ["teleport-api-key", "teleport-loading"]) expect(runtime(pane(name))).toEqual([]);
  });
});
