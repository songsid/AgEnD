/**
 * M-4346: once a Claude Code session has a title (`/rename`, kept across a restart), Claude draws it in the input box's
 * upper rule, right-aligned: `────…──── my-title ─`. The box reader only took a bare rule, so the box was not found and a
 * person's delivered message stayed "uncertain" (no proof).
 *
 * tests/fixtures/claude-2.1.341-titled-box.pane.txt is a live capture: Claude Code 2.1.341 under a real fleet (production
 * launch, a mock Messages API, `--network none`), after `/rename my-title`. The other panes here are that capture or a
 * live retry capture edited as each case says; the lower rule stays bare, so nothing with words in a rule starts a box.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ClaudePaneDetectors, readClaudeInputBox } from "../src/backend/claude-code.js";

const FIX = join(__dirname, "fixtures");
const live = readFileSync(join(FIX, "claude-2.1.341-titled-box.pane.txt"), "utf8");
const rows = live.split("\n");
const top = rows.findIndex(r => / my-title ─\s*$/.test(r));
const bottom = rows.findIndex((r, i) => i > top && /^─{10,}\s*$/.test(r));
const withRows = (edit: (r: string[]) => void) => { const r = [...rows]; edit(r); return r.join("\n"); };

describe("a titled box (live 2.1.341 capture)", () => {
  it("the capture has the title in the upper rule and a bare lower rule", () => {
    expect(top).toBeGreaterThan(0);
    expect(rows[top]).toMatch(/^─{10,} my-title ─\s*$/);
    expect(bottom).toBe(top + 2);
  });
  it("is read: the empty box", () => {
    expect(readClaudeInputBox(live)).toEqual({ text: "", collapsedPastes: 0 });
  });
  it("is read with what is typed in it", () => {
    expect(readClaudeInputBox(withRows(r => { r[top + 1] = "❯ hello there"; }))).toEqual({ text: "hello there", collapsedPastes: 0 });
  });
  it("is read with a title that has spaces in it", () => {
    expect(readClaudeInputBox(withRows(r => { r[top] = `${"─".repeat(90)} release checks 2 ─`; }))).toEqual({ text: "", collapsedPastes: 0 });
  });
});

describe("no false box", () => {
  it("a lower rule with words in it is not the box's", () => {
    expect(readClaudeInputBox(withRows(r => { r[bottom] = `${"─".repeat(100)} my-title ─`; }))).toBeNull();
  });
  it("a titled rule quoted in the transcript (indented) does not start a box", () => {
    expect(readClaudeInputBox(withRows(r => { r[top] = `  ${r[top]}`; }))).toBeNull();
  });
  it("a rule with words but no trailing rule after them is not a title", () => {
    expect(readClaudeInputBox(withRows(r => { r[top] = `${"─".repeat(100)} my-title`; }))).toBeNull();
  });
  it("words flush against the rule are not a title", () => {
    expect(readClaudeInputBox(withRows(r => { r[top] = `${"─".repeat(100)}my-title─`; }))).toBeNull();
  });
});

describe("a live retry row above a titled box is still seen", () => {
  const retry = readFileSync(join(FIX, "claude-2.1.306-error-429-retrying-statusline.pane.txt"), "utf8");
  const titled = retry.split("\n").map((r, i, all) => (i === all.findIndex(x => /^─{10,}\s*$/.test(x)) ? `${r.trimEnd().slice(0, -12)} my-title ─` : r)).join("\n");
  const types = (pane: string) => new ClaudePaneDetectors().getErrorPatterns().filter(e => { e.pattern.lastIndex = 0; return e.pattern.test(pane); }).map(e => e.type);
  it("the untitled capture and its titled copy both read as the 429 retry", () => {
    expect(titled).not.toBe(retry);
    expect(types(retry)).toEqual(["rate_limit"]);
    expect(types(titled)).toEqual(["rate_limit"]);
  });
});
