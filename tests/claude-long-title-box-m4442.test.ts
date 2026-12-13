/**
 * M-4442: a long session title is cut to fit the box's upper rule, leaving only six dashes before it. Seen live on
 * Claude Code 2.1.346 (a 120-column fleet pane): a branched session takes its first message as its title, ending
 * `(Branch 2)`. The box reader wanted ten, so it found no box. Every person's message to that agent stayed "uncertain"
 * (post-submit proof "unverifiable"), and an uncertain receipt cannot be forwarded: General's delegate_task with
 * forwards was refused as "Forwarded message verification is unavailable".
 *
 * The pane is the live 2.1.341 titled-box capture (tests/fixtures/claude-2.1.341-titled-box.pane.txt) with its upper
 * rule replaced by the row captured from the 2.1.346 pane (the receipt id made up).
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ClaudePaneDetectors, claudeAccountCopiedNow, readClaudeInputBox } from "../src/backend/claude-code.js";

const live = readFileSync(join(__dirname, "fixtures", "claude-2.1.341-titled-box.pane.txt"), "utf8");
const rows = live.split("\n");
const top = rows.findIndex(r => / my-title ─\s*$/.test(r));
const LONG = "────── [agend-human-id:hmsg-00000000-0000-4000-8000-000000000000] [system:headers] Human headers use [hid:h (Branch 2) ─";
const withTop = (row: string) => { const r = [...rows]; r[top] = row; return r.join("\n"); };

describe("a box whose title was cut to fit (live 2.1.346 row)", () => {
  it("the captured row is 120 columns with six dashes before the title", () => {
    expect([[...LONG].length, /^(─+) /.exec(LONG)![1]!.length]).toEqual([120, 6]);
  });
  it("is read: the empty box, and with what is typed in it", () => {
    expect(readClaudeInputBox(withTop(LONG))).toEqual({ text: "", collapsedPastes: 0 });
    const typed = [...rows]; typed[top] = LONG; typed[top + 1] = "❯ hello there";
    expect(readClaudeInputBox(typed.join("\n"))).toEqual({ text: "hello there", collapsedPastes: 0 });
  });
  it("four dashes before a title still make the rule", () => {
    expect(readClaudeInputBox(withTop(`──── ${"t".repeat(100)} ─`))).toEqual({ text: "", collapsedPastes: 0 });
  });
  it("the account-copy check finds the same box", () => {
    const r = [...rows]; r[top] = LONG;
    r.splice(top, 0, "∷ Copied to work. The original stays with personal.", "");
    expect(claudeAccountCopiedNow(r.join("\n"), "work")).toBe(true);
  });
});

describe("still no false box", () => {
  it("three dashes before a title are not the box's rule", () => {
    expect(readClaudeInputBox(withTop(`─── ${"t".repeat(100)} ─`))).toBeNull();
  });
  it("a short bare rule (no title) is not the box's rule", () => {
    expect(readClaudeInputBox(withTop("──────"))).toBeNull();
  });
  it("the cut title quoted in the transcript (indented) does not start a box", () => {
    expect(readClaudeInputBox(withTop(`  ${LONG}`))).toBeNull();
  });
  it("a cut title with no rule after it is not a title", () => {
    expect(readClaudeInputBox(withTop(LONG.slice(0, -2)))).toBeNull();
  });
});

// S-380 (Fable, #5182): CLAUDE_LIVE_TAIL carries the top rule as pattern source (CLAUDE_BOX_TOP_RULE_SRC); it must take the
// cut title too, or a live retry row above that box reads as history and the retry is missed.
describe("a live retry row above a box whose title was cut to fit is still seen", () => {
  const retry = readFileSync(join(__dirname, "fixtures", "claude-2.1.306-error-429-retrying-statusline.pane.txt"), "utf8");
  const cut = retry.split("\n").map((r, i, all) => (i === all.findIndex(x => /^─{10,}\s*$/.test(x)) ? LONG : r)).join("\n");
  const types = (pane: string) => new ClaudePaneDetectors().getErrorPatterns().filter(e => { e.pattern.lastIndex = 0; return e.pattern.test(pane); }).map(e => e.type);
  it("the capture with the 6-dash cut-title row as its upper rule reads as the 429 retry", () => {
    expect(cut).not.toBe(retry);
    expect(cut.includes(LONG)).toBe(true);
    expect(types(cut)).toEqual(["rate_limit"]);
  });
});
