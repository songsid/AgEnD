/**
 * M-5063 (gflow, 12-22): after a turn, Claude Code paints a prompt suggestion in its empty box, faint
 * (`❯\u00a0ESC[2m…ESC[0m`, the live pane at 14:25). A plain capture-pane shows it as typed text, so every reader of the
 * box saw a draft. Now:
 * - the pane leaves the box row's faint text out of plain captures (a styled capture, read only when the box shows
 *   something), keeping Claude's faint queued placeholder, which is the box's own reading of a queue;
 * - AgEnD's flag-level settings turn suggestions off (claude 2.1.355: promptSuggestionEnabled);
 * - a delivery still waiting for the pane to read idle says why, once a minute.
 * The frames are an idle 2.1.293 fixture with its box row rewritten as the live pane painted it (the gflow capture
 * itself is the person's conversation and is not committed).
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ClaudeCodeBackend, readClaudeInputBox } from "../src/backend/claude-code.js";
import { plainRowWithoutFaint, withoutFaintComposer } from "../src/ansi-faint.js";
import { TmuxManager } from "../src/tmux-manager.js";
import { tmuxReadArgs } from "../src/tmux-read.js";

const dirs: string[] = [];
afterEach(() => { vi.useRealTimers(); for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

const IDLE = readFileSync(join(__dirname, "fixtures", "claude-2.1.293-idle-empty.pane.txt"), "utf8");
const BOX = "❯\u00a0";
const SUGGESTION = "檢查完就直接傳給使用者";
// The live 14:25 row, byte for byte: default colour, the prompt and NBSP, then the suggestion faint.
const STYLED_ROW = `\x1b[39m${BOX}\x1b[2m${SUGGESTION}\x1b[0m`;
const withRow = (pane: string, row: string) => pane.replace(/^❯\u00a0.*$/m, row);
const plain = withRow(IDLE, BOX + SUGGESTION);
const styled = withRow(IDLE, STYLED_ROW);
const composer = new ClaudeCodeBackend(mkdtempSync(join(tmpdir(), "agend-m5063-"))).composerFaint();

describe("M-5063: Claude's faint prompt suggestion is not input", () => {
  it("the old reading: a plain capture shows the suggestion as the box's text", () => {
    expect(readClaudeInputBox(plain)?.text).toBe(SUGGESTION);
  });

  it("with the styled capture, the box reads empty", () => {
    const pane = withoutFaintComposer(plain, styled, composer);
    expect(readClaudeInputBox(pane)?.text).toBe("");
    // Only that row changed.
    expect(pane.split("\n").filter((row, i) => row !== plain.split("\n")[i])).toEqual([BOX.trimEnd()]);
  });

  it("typed text (not faint) stays, and so does typed text with a faint tail after it", () => {
    const typed = withRow(IDLE, BOX + "run the tests");
    expect(readClaudeInputBox(withoutFaintComposer(typed, withRow(IDLE, `${BOX}run the tests`), composer))?.text).toBe("run the tests");
    const mixed = withRow(IDLE, `${BOX}run\x1b[2m the tests\x1b[0m`);
    expect(plainRowWithoutFaint(`${BOX}run\x1b[2m the tests\x1b[0m`)).toBe(`${BOX}run`);
    expect(readClaudeInputBox(withoutFaintComposer(withRow(IDLE, BOX + "run the tests"), mixed, composer))?.text).toBe("run");
  });

  it("Claude's faint queued placeholder is the box's reading of its queue: kept", () => {
    const placeholder = "Press up to edit queued messages";
    const pane = withoutFaintComposer(withRow(IDLE, BOX + placeholder), withRow(IDLE, `${BOX}\x1b[2m${placeholder}\x1b[0m`), composer);
    expect(pane).toContain(BOX + placeholder);
  });

  it("a pane that moved between the two captures keeps the plain capture (fail safe: read as typed)", () => {
    const moved = withRow(IDLE, `\x1b[39m${BOX}\x1b[2mSomething else\x1b[0m`);
    expect(withoutFaintComposer(plain, moved, composer)).toBe(plain);
  });

  it("SGR parameters that are colours, not faint, are never read as faint (38;5;2, 22 ends faint)", () => {
    expect(plainRowWithoutFaint(`${BOX}\x1b[38;5;2mgreen\x1b[0m`)).toBe(`${BOX}green`);
    expect(plainRowWithoutFaint(`${BOX}\x1b[2mfaint\x1b[22mnormal`)).toBe(`${BOX}normal`);
    expect(plainRowWithoutFaint(`${BOX}\x1b]8;;https://example.test\x07link\x1b]8;;\x07`)).toBe(`${BOX}link`);
  });

  // Prism r1 P2 #1: a suggestion that wraps onto a continuation row of the box was read as "\nmore".
  const wrap = (first: string, cont: string) => IDLE.replace(/^❯\u00a0.*$/m, `${first}\n${cont}`);
  it("a faint suggestion wrapped onto a continuation row reads as an empty box", () => {
    const plainWrapped = wrap(`${BOX}suggest text`, "  more");
    const styledWrapped = wrap(`\x1b[39m${BOX}\x1b[2msuggest text\x1b[0m`, "  \x1b[2mmore\x1b[0m");
    expect(readClaudeInputBox(plainWrapped)?.text).toBe("suggest text\nmore");
    expect(readClaudeInputBox(withoutFaintComposer(plainWrapped, styledWrapped, composer))?.text).toBe("");
    // Real wrapped text stays, with a faint tail on its continuation row left out.
    const typed = wrap(`${BOX}run`, "  the tests");
    expect(readClaudeInputBox(withoutFaintComposer(typed, wrap(`${BOX}run`, "  the tests"), composer))?.text).toBe("run\nthe tests");
    expect(readClaudeInputBox(withoutFaintComposer(typed, wrap(`${BOX}run`, "  the\x1b[2m tests\x1b[0m"), composer))?.text).toBe("run\nthe");
  });

  // Prism r1 P2 #2: with the live box empty, a faint `❯` row in the history above was rewritten.
  it("a faint ❯ row in the history above an empty live box is left as it is, and no styled read is made", async () => {
    const rows = IDLE.split("\n");
    const box = rows.findIndex(r => r.startsWith(BOX));
    const withHistory = (row: string) => [...rows.slice(0, box - 4), row, ...rows.slice(box - 4)].join("\n");
    const plainH = withHistory(`${BOX}older echo`), styledH = withHistory(`${BOX}\x1b[2molder echo\x1b[0m`);
    expect(readClaudeInputBox(plainH)?.text).toBe("");
    expect(withoutFaintComposer(plainH, styledH, composer)).toBe(plainH);
    const t = new TmuxManager("s", "@1");
    const reads: boolean[] = [];
    vi.spyOn(t as any, "read").mockImplementation(async (q: any) => { reads.push(!!q.styled); return q.styled ? styledH : plainH; });
    t.setComposerFaint(composer);
    expect(await t.capturePane()).toBe(plainH);
    expect(reads).toEqual([false]);
  });

  // Prism r2: a rule, `❯ [faint old prompt]`, an unindented `[faint ● answer]`, a rule. Not the box: it reads null, and
  // the filter must not erase the answer row to make it an empty one.
  it("rows between two rules with an unindented row are not the box: no styled read, the pane unchanged, still null", async () => {
    const plainR = wrap(`${BOX}old prompt`, "● answer"), styledR = wrap(`${BOX}\x1b[2mold prompt\x1b[0m`, "\x1b[2m● answer\x1b[0m");
    expect(readClaudeInputBox(plainR)).toBeNull();
    expect(withoutFaintComposer(plainR, styledR, composer)).toBe(plainR);
    const t = new TmuxManager("s", "@1");
    const reads: boolean[] = [];
    vi.spyOn(t as any, "read").mockImplementation(async (q: any) => { reads.push(!!q.styled); return q.styled ? styledR : plainR; });
    t.setComposerFaint(composer);
    const got = await t.capturePane();
    expect(got).toBe(plainR);
    expect(reads).toEqual([false]);
    expect(readClaudeInputBox(got)).toBeNull();
  });

  it("a box rule that moved between the two captures keeps the plain capture", () => {
    const styledMoved = styled.replace(/^─{10,}$/m, "x".repeat(20));
    expect(withoutFaintComposer(plain, styledMoved, composer)).toBe(plain);
  });

  // rig-5063 B (real Claude Code 2.1.354, suggestions on): Claude's own cursor is a reverse-video cell on the
  // suggestion's first character, and the rest is faint in a combined `0;2`. Read before this fix: "m".
  it("the painted row from the real CLI: the cursor cell on a suggestion is part of it, and the box reads empty", () => {
    const painted = "\x1b[39m❯\u00a0\x1b[7mm\x1b[0;2mock reply 4\x1b[0m";
    const pl = withRow(IDLE, `${BOX}mock reply 4`), st = withRow(IDLE, painted);
    expect(readClaudeInputBox(pl)?.text).toBe("mock reply 4");
    expect(readClaudeInputBox(withoutFaintComposer(pl, st, composer))?.text).toBe("");
    // The cursor cell alone (C: an empty box), after typed text, or on typed text, is not a suggestion: kept.
    expect(plainRowWithoutFaint(`\x1b[39m${BOX}\x1b[7m \x1b[0m`)).toBe(`${BOX} `);
    expect(plainRowWithoutFaint(`${BOX}run\x1b[7m \x1b[0m`)).toBe(`${BOX}run `);
    expect(plainRowWithoutFaint(`${BOX}\x1b[7mr\x1b[0mun`)).toBe(`${BOX}run`);
    // Prism r4: only one displayed character is a cursor cell. A longer reverse span is real text and stays; the faint
    // tail after it is still left out.
    const mixedPl = withRow(IDLE, `${BOX}run tests next`), mixedSt = withRow(IDLE, `${BOX}\x1b[7mrun tests\x1b[0;2m next\x1b[0m`);
    expect(readClaudeInputBox(withoutFaintComposer(mixedPl, mixedSt, composer))?.text).toBe("run tests");
    // Prism r5: a colour change inside the reverse span does not split it.
    expect(plainRowWithoutFaint(`${BOX}\x1b[7mrun test\x1b[31ms\x1b[0;2m next\x1b[0m`)).toBe(`${BOX}run tests`);
    expect(plainRowWithoutFaint(`${BOX}\x1b[7mrun test\x1b[38;5;7ms\x1b[0;2m next\x1b[0m`)).toBe(`${BOX}run tests`);
    // …while a colour change around a single cursor cell leaves it one cell.
    expect(plainRowWithoutFaint(`${BOX}\x1b[7;31mm\x1b[0;2mock\x1b[0m`)).toBe(BOX);
    // One grapheme of several code units is still one cell.
    expect(plainRowWithoutFaint(`${BOX}\x1b[7mé\x1b[0;2mtude\x1b[0m`)).toBe(BOX);
    expect(plainRowWithoutFaint(`${BOX}\x1b[7m👍🏽\x1b[0;2m ok\x1b[0m`)).toBe(BOX);
    // A colour index 7 is not reverse video.
    expect(plainRowWithoutFaint(`${BOX}\x1b[38;5;7mx\x1b[0;2mfaint\x1b[0m`)).toBe(`${BOX}x`);
    // The queued placeholder with the cursor on its first letter stays whole.
    const ph = "Press up to edit queued messages";
    expect(plainRowWithoutFaint(`${BOX}\x1b[7mP\x1b[0;2m${ph.slice(1)}\x1b[0m`, composer.keep)).toBe(BOX + ph);
  });

  it("the styled read is capture-pane -e", () => {
    expect(tmuxReadArgs({ kind: "capture", session: "s", window: "@1", styled: true })).toEqual(["capture-pane", "-t", "s:@1", "-p", "-e"]);
    expect(tmuxReadArgs({ kind: "capture", session: "s", window: "@1" })).not.toContain("-e");
  });

  it("TmuxManager reads styled only when the box shows something, and returns the box without the suggestion", async () => {
    const t = new TmuxManager("s", "@1");
    const reads: boolean[] = [];
    let screen = plain;
    vi.spyOn(t as any, "read").mockImplementation(async (q: any) => { reads.push(!!q.styled); return q.styled ? styled : screen; });
    t.setComposerFaint(composer);
    expect(readClaudeInputBox(await t.capturePane())?.text).toBe("");
    expect(reads).toEqual([false, true]);
    screen = IDLE;                              // an empty box: one plain read only
    reads.length = 0;
    expect(await t.capturePane()).toBe(IDLE);
    expect(reads).toEqual([false]);
    t.setComposerFaint(null);                   // no backend filter: as before
    screen = plain; reads.length = 0;
    expect(await t.capturePane()).toBe(plain);
    expect(reads).toEqual([false]);
  });

  it("a styled read that fails keeps the plain capture", async () => {
    const t = new TmuxManager("s", "@1");
    vi.spyOn(t as any, "read").mockImplementation(async (q: any) => { if (q.styled) throw new Error("tmux gone"); return plain; });
    t.setComposerFaint(composer);
    expect(await t.capturePane()).toBe(plain);
  });

  it("AgEnD's flag-level settings turn Claude's prompt suggestions off", () => {
    const dir = mkdtempSync(join(tmpdir(), "agend-m5063-settings-")); dirs.push(dir);
    new ClaudeCodeBackend(dir).writeConfig({ instanceName: "t", workingDirectory: "/tmp", mcpServers: {}, instructions: undefined } as any);
    expect(JSON.parse(readFileSync(join(dir, "claude-settings.json"), "utf8")).promptSuggestionEnabled).toBe(false);
  });
});

describe("M-5063: a delivery waiting for the pane to read idle says why", () => {
  it("logs the held wait once a minute with the readings the gate uses, and stops when the wait ends", async () => {
    vi.useFakeTimers();
    const { Daemon } = await import("../src/daemon.js");
    const root = mkdtempSync(join(tmpdir(), "agend-m5063-held-")); dirs.push(root);
    const warn = vi.fn();
    const logger = { info() {}, warn, error() {}, debug() {}, child() { return logger; } } as any;
    let idle = false;
    let release!: (v: boolean) => void;
    const control = {
      isIdle: () => idle, getLastOutputAt: () => Date.now() - 5_000, getObservationResetAt: () => 0, hasOutputSince: () => true,
      waitUntilIdle: vi.fn(() => new Promise<boolean>(r => { release = r; })),
    };
    const d: any = new Daemon("rep", { working_directory: root, backend: "claude-code", log_level: "silent",
      restart_policy: { max_retries: 0, backoff: "linear", reset_after: 0 }, context_guardian: { grace_period_ms: 600_000, max_age_hours: 0 } } as any,
      root, false, new ClaudeCodeBackend(root) as any, control as any, logger);
    vi.spyOn(d, "canTrustRedrawIdleState").mockReturnValue(false);
    const wait = d.waitForPaneIdleForDelivery("@1", 30 * 60_000);
    await vi.advanceTimersByTimeAsync(59_000);
    expect(warn.mock.calls.filter(c => c[1] === "Delivery waiting for the pane to read idle")).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(2_000);
    const held = warn.mock.calls.filter(c => c[1] === "Delivery waiting for the pane to read idle");
    expect(held).toHaveLength(1);
    expect(held[0]![0]).toMatchObject({ silent: false, trusted: false, lastOutputAgoMs: expect.any(Number) });
    expect(held[0]![0].waitedMs).toBeGreaterThanOrEqual(60_000);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(warn.mock.calls.filter(c => c[1] === "Delivery waiting for the pane to read idle")).toHaveLength(2);
    idle = true; release(true);
    await expect(wait).resolves.toBe(true);
    await vi.advanceTimersByTimeAsync(180_000);
    expect(warn.mock.calls.filter(c => c[1] === "Delivery waiting for the pane to read idle")).toHaveLength(2);
  });

  it("the order of the readings is unchanged: a trusted idle pane answers at once; an untrusted one still asks tmux", async () => {
    vi.useFakeTimers();
    const { Daemon } = await import("../src/daemon.js");
    const root = mkdtempSync(join(tmpdir(), "agend-m5063-idle-")); dirs.push(root);
    const warn = vi.fn();
    const logger = { info() {}, warn, error() {}, debug() {}, child() { return logger; } } as any;
    const control = { isIdle: () => true, getLastOutputAt: () => 0, getObservationResetAt: () => 0, hasOutputSince: () => false, waitUntilIdle: vi.fn() };
    const d: any = new Daemon("rep", { working_directory: root, backend: "claude-code", log_level: "silent",
      restart_policy: { max_retries: 0, backoff: "linear", reset_after: 0 }, context_guardian: { grace_period_ms: 600_000, max_age_hours: 0 } } as any,
      root, false, new ClaudeCodeBackend(root) as any, control as any, logger);
    vi.spyOn(d, "canTrustRedrawIdleState").mockReturnValue(true);
    vi.spyOn(d, "isPaneIdleForDelivery").mockReturnValue(true);
    await expect(d.waitForPaneIdleForDelivery("@1", 1_000)).resolves.toBe(true);
    expect(control.waitUntilIdle).not.toHaveBeenCalled();
    // Untrusted: tmux's own wait, as before M-5063 — even when the pane already reads idle (daemon.test "recovers a
    // swallowed first Enter for Codex" counts that call).
    d.canTrustRedrawIdleState.mockReturnValue(false);
    control.waitUntilIdle.mockResolvedValue(true);
    await expect(d.waitForPaneIdleForDelivery("@1", 1_000)).resolves.toBe(true);
    expect(control.waitUntilIdle).toHaveBeenCalledTimes(1);
    expect(warn).not.toHaveBeenCalled();
  });
});
