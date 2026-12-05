/**
 * M-4172: the two Claude Code 2.1.337 changes that broke AgEnD's readers, each pinned in both shapes (2.1.336 and 2.1.337, captured
 * by the audit rig: scripts/manual/claude-version-audit/errors-final.sh, pass1.sh and signin-screens.sh).
 *
 * 1. "Changed most warnings, errors and notices in the conversation to start with a ∷ mark": a final API error row reads
 *    `∷ API Error: …` where it read `● API Error: …`. The exhausted 429's failover, the exhausted 529's notice and the model-minimum
 *    refusal were anchored to `●`.
 * 2. "Changed dialogs to take fewer lines: text fields have no border": the OAuth paste-code field is a bare `>` row where it was
 *    a `╭│╰` box. An agent parked at that screen was no longer held as a sign-in, and the setup-token transport's code step
 *    (Get a token for me) read as a bare link with no code field.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ClaudeCodeBackend, claudeLoginScreenActive } from "../src/backend/claude-code.js";
import { claudeMinimumError } from "../src/claude-model-minimum.js";
import { structuredSignInPrompt } from "../src/structured-signin.js";

const pane = (v: string, name: string) => readFileSync(new URL(`./fixtures/claude-2.1.${v}-${name}.pane.txt`, import.meta.url), "utf8");
const backend = new ClaudeCodeBackend("/tmp/agend-claude-2.1.337-fixture");
/** The final (not in-progress) error entries that read a pane, as type/action/message. */
const finals = (p: string) => backend.getErrorPatterns().filter(e => !e.inProgress && e.pattern.test(p)).map(e => `${e.type}/${e.action}/${e.message}`);
const VERSIONS = ["336", "337"] as const;
const MARK = { "336": "●", "337": "∷" } as const;

describe("2.1.337's ∷ mark on the final API error rows (real panes, both versions)", () => {
  for (const v of VERSIONS) {
    it(`2.1.${v}: the exhausted 429 fails over`, () => {
      const p = pane(v, "final-e429");
      expect(p).toMatch(new RegExp(`^${MARK[v]} API Error: Request rejected \\(429\\) · mock rate_limit_error$`, "m"));
      expect(finals(p)).toEqual(["rate_limit/failover/API rate limit reached"]);
    });
    it(`2.1.${v}: the exhausted 529 notifies "API overloaded"`, () => {
      const p = pane(v, "final-e529");
      expect(p).toMatch(new RegExp(`^${MARK[v]} API Error: Repeated 529 Overloaded errors\\.`, "m"));
      expect(finals(p)).toEqual(["rate_limit/notify/API overloaded"]);
    });
    it(`2.1.${v}: the model-minimum refusal names both versions and notifies an outdated CLI`, () => {
      const p = pane(v, "final-e400min");
      expect(p).toMatch(new RegExp(`^${MARK[v]} API Error: 400 Claude Code 2\\.1\\.220 does not support this model;`, "m"));
      expect(claudeMinimumError(p)).toEqual({ running: "2.1.220", required: "2.1.280" });
      expect(finals(p)).toEqual(["outdated_cli/notify/Claude Code cannot run this model with its current version"]);
    });
  }

  it("the anchor still needs a mark: the words alone at a row start (a reply quoting them) are not the final row", () => {
    const quoted = pane("337", "final-e429").replace(/^∷ (API Error: Request rejected)/m, "  $1");
    expect(finals(quoted)).toEqual([]);
    const other = pane("337", "final-e429").replace(/^∷ /m, "※ ");
    expect(finals(other)).toEqual([]);
  });
});

describe("2.1.337's borderless paste-code field (real screens, both versions)", () => {
  for (const v of VERSIONS) {
    it(`2.1.${v}: an agent parked at the OAuth URL screen is held as a sign-in`, () => {
      const p = pane(v, "onboarding-oauth-url");
      expect(p).toMatch(v === "336" ? /^ Paste code here if prompted\n ╭/m : /^ Paste code here if prompted\n >$/m);
      expect(claudeLoginScreenActive(p)).toBe(true);
      expect(backend.getRuntimeDialogs().filter(d => (d.isActive ? d.isActive(p) : d.pattern.test(p))).map(d => d.description))
        .toEqual([expect.stringContaining("sign-in screen")]);
    });
    it(`2.1.${v}: claude setup-token's stripped stream is the code step, with its link (Get a token for me)`, () => {
      const p = pane(v, "setup-token-code");
      expect(p).toMatch(v === "336" ? /\nPastecodehereifprompted\n╭/ : /\nPastecodehereifprompted\n>[ \n]*$/);
      expect(structuredSignInPrompt("claude-code", p)).toEqual({
        phase: "code", url: "https://claude.ai/oauth/authorize?SYNTHETICsetupTokenLinkSYNTHETICxxxxxxxxxxx",
      });
    });
  }

  it("a typed code after the `>` is still the code step and still the parked sign-in", () => {
    expect(structuredSignInPrompt("claude-code", pane("337", "setup-token-code").trimEnd() + " abc123").phase).toBe("code");
    expect(claudeLoginScreenActive(pane("337", "onboarding-oauth-url").replace(/^ >$/m, " > abc123"))).toBe(true);
  });

  it("the field must end the setup-token screen, under its label: later output, or a `>` without the label, is not the code step", () => {
    const p = pane("337", "setup-token-code").trimEnd();
    expect(structuredSignInPrompt("claude-code", `${p}\nsomething else`).phase).not.toBe("code");
    expect(structuredSignInPrompt("claude-code", p.replace("Pastecodehereifprompted\n", "")).phase).not.toBe("code");
  });

  it("on the OAuth screen only the field may sit between the label and the footer: another row there is not the sign-in", () => {
    expect(claudeLoginScreenActive(pane("337", "onboarding-oauth-url").replace(/^ >$/m, " something else"))).toBe(false);
  });

  it("#4846 review: two `>` rows in the field's slot are quoted text, not the field (OAuth screen and setup-token); one field, boxed or bare, still is", () => {
    const oauth = pane("337", "onboarding-oauth-url");
    expect(claudeLoginScreenActive(oauth.replace(/^ >$/m, " > first quoted line\n > second quoted line"))).toBe(false);
    expect(claudeLoginScreenActive(oauth.replace(/^ >$/m, " >\n >"))).toBe(false);
    expect(claudeLoginScreenActive(oauth.replace(/^ >$/m, " ╭────╮\n │    │\n ╰────╯\n >"))).toBe(false);
    expect(claudeLoginScreenActive(oauth)).toBe(true);
    expect(claudeLoginScreenActive(pane("336", "onboarding-oauth-url"))).toBe(true);
    const token = pane("337", "setup-token-code").trimEnd();
    expect(structuredSignInPrompt("claude-code", `${token} first\n> second`).phase).not.toBe("code");
    // The one-line `auth login` prompt (inline form) is unchanged.
    expect(structuredSignInPrompt("claude-code", "If the browser didn't open, visit: https://claude.ai/oauth/authorize?x\nPaste code here if prompted >").phase).toBe("code");
  });
});
