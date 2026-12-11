/**
 * M-4414 (live miss, 12-12): a subagent's dangerous command on Claude Code 2.1.345 was held for a person for ten minutes
 * instead of answered No. The card's title row carried a right-aligned hint, `ctrl+x r to report unwanted prompt`, after
 * "Bash command · from the general-purpose agent" — and SHELL_TITLE ended at the title, so the card was not proven a shell
 * command's and only the hold-only entry matched. The hint is in 2.1.341, 2.1.345 and 2.1.346 alike (shown when Claude
 * offers reporting the prompt); the isolated audit never met it. The fixture is that live screen (paths made generic).
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ClaudeCodeBackend, claudeDangerousCommandPromptState } from "../src/backend/claude-code.js";
import { SHELL_TITLE } from "../src/selection-card.js";

const live = readFileSync(new URL("./fixtures/claude-2.1.345-danger-subagent-report-hint.pane.txt", import.meta.url), "utf8");
const backend = new ClaudeCodeBackend("/tmp/agend-claude-m4414-fixture");
type Dialog = { pattern: RegExp; isActive?: (pane: string) => boolean; description: string; keys?: string[]; holdOnly?: boolean };
const acting = (p: string) => (backend.getRuntimeDialogs() as Dialog[]).filter(d => d.pattern.test(p) && (d.isActive ? d.isActive(p) : true));

describe("a dangerous command whose title row carries 'ctrl+x r to report unwanted prompt' (M-4414)", () => {
  it("the live 2.1.345 subagent card is answered No (Down, Enter), never held", () => {
    expect(claudeDangerousCommandPromptState(live)).toEqual({ active: true, cursor: "yes" });
    const entries = acting(live);
    expect(entries.map(d => d.description)).toEqual(["Claude dangerous-command prompt — select No"]);
    expect(entries[0]!.keys).toEqual(["Down", "Enter"]);
  });
  it("with the cursor already on No: Enter", () => {
    const onNo = live.replace(" ❯ 1. Yes\n   2. No", "   1. Yes\n ❯ 2. No");
    expect(acting(onNo).map(d => [d.description, d.keys])).toEqual([["Claude dangerous-command prompt — confirm No", ["Enter"]]]);
  });
  it("the main agent's card with the same hint is read as a shell command's too", () => {
    const main = live.replace(" Bash command · from the general-purpose agent", " Bash command                                 ");
    expect(acting(main).map(d => d.description)).toEqual(["Claude dangerous-command prompt — select No"]);
  });
  it("SHELL_TITLE takes exactly that right-aligned hint, and nothing else after the title", () => {
    const pad = (s: string) => s + " ".repeat(Math.max(2, 85 - s.length)) + "ctrl+x r to report unwanted prompt";
    for (const t of [" Bash command", " Bash command · from the general-purpose agent", " PowerShell command (unsandboxed)", " Run command"])
      expect(SHELL_TITLE.test(pad(t)), t).toBe(true);
    expect(SHELL_TITLE.test(" Bash command · from the general-purpose agent")).toBe(true);           // unchanged without it
    for (const bad of [" Bash command ctrl+x r to report unwanted prompt",                             // not right-aligned (one space)
      pad(" Bash command").replace("report unwanted prompt", "approve this prompt"),                // another hint
      pad(" Bash command") + " and more", " Bash command   something else", " Tool use   ctrl+x r to report unwanted prompt"])
      expect(SHELL_TITLE.test(bad), bad).toBe(false);
  });
});

// M-4433 (user rule 12-12: a dangerous command always gets No from AgEnD, and the main agent is told).
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { vi, afterEach } from "vitest";
import { claudeDangerousBlockedNotice, claudeDangerousCancelCard } from "../src/backend/claude-code.js";
import { Daemon } from "../src/daemon.js";

const main346 = readFileSync(new URL("./fixtures/claude-2.1.346-bypass-dangerous-rm-prompt.pane.txt", import.meta.url), "utf8");
const TAIL = "Do not retry it or rewrite it to get past the guard. Delete with literal paths in a separate command, move the files to the trash or recycle bin, or ask the person to run it themselves.";

describe("M-4433: the notice to the main agent names who, what it was doing and Claude's warning — never the command", () => {
  it("a subagent's prompt (the live screen)", () => {
    expect(claudeDangerousBlockedNotice(live)).toBe([
      "[system:dangerous-command-blocked]",
      "AgEnD's safety guard refused a dangerous command from your general-purpose subagent. The person did not decline it, and it did not run.",
      "What it was doing: Remove my scratch diff dumps and confirm worktree is untouched",
      "Claude Code's warning: Dangerous rmdir operation on '.': Claude Code can't follow the directory changes in this command, so it can't tell what that would remove",
      TAIL].join("\n"));
  });
  it("the main agent's own prompt (real 2.1.346 capture)", () => {
    const notice = claudeDangerousBlockedNotice(main346);
    expect(notice).toBe([
      "[system:dangerous-command-blocked]",
      "AgEnD's safety guard refused a dangerous command from you. The person did not decline it, and it did not run.",
      "What it was doing: cleanup",
      "Claude Code's warning: Dangerous rm operation on statically-unresolvable target: command substitution output",
      TAIL].join("\n"));
  });
  it("no argument text reaches it: nothing from the command box, whatever it holds", () => {
    for (const [pane, words] of [[live, ["rm -f", ".fm-diff.txt", "rmdir .", "git status", "/home/user"]], [main346, ["rm -rf", "agend-safe-probe", "echo"]]] as const)
      for (const w of words) expect(claudeDangerousBlockedNotice(pane), w).not.toContain(w);
    // A card with no dashed command box: no description is read (the row could be the command itself).
    const noBox = live.replace(/^╌+$/gm, "");
    expect(claudeDangerousBlockedNotice(noBox)).not.toContain("What it was doing");
    expect(claudeDangerousBlockedNotice(noBox)).not.toContain("rm -f");
  });
  it("each line is one line, control characters stripped, at most 200 characters; missing lines are left out", () => {
    const long = live.replace("Remove my scratch diff dumps", "Remove\u001b[31m " + "x".repeat(400));
    const what = claudeDangerousBlockedNotice(long).split("\n").find(l => l.startsWith("What it was doing: "))!;
    expect(what.length).toBeLessThanOrEqual("What it was doing: ".length + 200);
    expect(what).not.toMatch(/[\x00-\x1f\x7f]/);
    expect(claudeDangerousBlockedNotice("no prompt here")).toBe([
      "[system:dangerous-command-blocked]",
      "AgEnD's safety guard refused a dangerous command from you. The person did not decline it, and it did not run.", TAIL].join("\n"));
  });
  it("every auto-answering danger entry builds its notice from the answered screen", () => {
    const answering = (backend.getRuntimeDialogs() as any[]).filter(d => d.interactionKind === "dangerous_command" && !d.holdOnly);
    expect(answering.map(d => d.description)).toEqual(["Claude dangerous-command prompt — select No", "Claude dangerous-command prompt — confirm No",
      "Claude dangerous-command prompt (choices not readable) — cancel with Esc, never Yes"]);
    for (const d of answering) expect(d.postDismissNotice.build).toBe(claudeDangerousBlockedNotice);
  });
});

describe("M-4433: a danger prompt whose choices cannot be read is cancelled with Esc, never Yes; Cancel stays on Needs you", () => {
  const unread = live.replace(" ❯ 1. Yes", "   1. Yes");                                   // no cursor anywhere
  const unproven = live.replace(/^ Bash command · from the general-purpose agent.*$/m, " Bash command   (some new layout)");
  it.each([["no cursor", unread], ["a card not proven a shell command's", unproven]])("%s: Esc", (_label, p) => {
    const entries = acting(p);
    expect(entries.map(d => [d.description, d.keys])).toEqual([
      ["Claude dangerous-command prompt (choices not readable) — cancel with Esc, never Yes", ["Escape"]],
      ["Claude dangerous-command prompt (unknown cursor, or not proven a shell command's card) — holding for a human, never auto-selecting", []]]);
  });
  it("without Claude's own danger warning (another kind of card with the same question and footer): held, never keyed", () => {
    const noWarning = unread
      .replace(" │ Dangerous rmdir operation on '.': Claude Code can't follow the directory changes in this command, so it can't tell", " │ Claude Code wants to check something first")
      .replace(" │ what that would remove", " │ before it goes on");
    expect(acting(noWarning).map(d => d.keys)).toEqual([[]]);
  });
  it("if it stays, Needs you offers Cancel (Esc) when the choices cannot be read, and never Yes", () => {
    const hold = (backend.getRuntimeDialogs() as any[]).find(d => d.holdOnly && d.interactionKind === "dangerous_command");
    const card = hold.remoteCard(unproven);
    expect(card).toMatchObject({ kind: "question", options: [{ n: 1, title: "Cancel", submitKey: "Escape" }], noSkip: true, humanOnly: true });
    expect(card.question).toContain("Do you want to proceed?");
    expect(JSON.stringify(card)).not.toMatch(/"title":"Yes/);
    expect(claudeDangerousCancelCard("no prompt here")).toBeNull();
  });
});

describe("M-4433: the daemon pastes the notice built from the screen it answered", () => {
  const dirs: string[] = [];
  afterEach(() => { vi.useRealTimers(); for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
  it("the live subagent prompt: Down, Enter, then one notice naming the subagent, with no command text", async () => {
    vi.useFakeTimers();
    const dir = mkdtempSync(join(tmpdir(), "agend-m4433-")); dirs.push(dir);
    writeFileSync(join(dir, "window-id"), "@9");
    const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const daemon = new Daemon("m4433", { working_directory: "/tmp", backend: "claude-code", restart_policy: { max_retries: 0, backoff: "linear", reset_after: 0 },
      context_guardian: { grace_period_ms: 600_000, max_age_hours: 0 }, hang_detector: { enabled: false, timeout_minutes: 10, idle_debounce_ms: 10 }, log_level: "silent",
    } as any, dir, false, new ClaudeCodeBackend(dir), undefined, { child: () => logger } as any) as any;
    const state = { pane: live }, keys: string[] = [];
    daemon.tmux = { capturePane: vi.fn(async () => state.pane), isWindowAlive: vi.fn(async () => true),
      sendSpecialKey: vi.fn(async (k: string) => { keys.push(k); if (k === "Enter") state.pane = "──────────\n❯\n──────────\n  ok"; return true; }),
      pasteText: vi.fn(async () => true), pasteBuffer: vi.fn(async () => true), getWindowId: () => "@9", getLastPasteError: () => null,
      isLastPasteFailureRecoverable: () => true, getLastSendSpecialKeyError: () => null };
    daemon.submitSystemPaste = vi.fn(async () => true);
    daemon.controlClient = { isIdle: () => true, waitUntilIdle: async () => true };
    daemon.startErrorMonitor();
    await vi.advanceTimersByTimeAsync(5_500);
    expect(keys).toEqual(["Down", "Enter"]);
    await vi.advanceTimersByTimeAsync(6_000);
    expect(daemon.submitSystemPaste).toHaveBeenCalledOnce();
    expect(daemon.submitSystemPaste.mock.calls[0][0]).toBe(claudeDangerousBlockedNotice(live));
    expect(daemon.submitSystemPaste.mock.calls[0][0]).not.toContain("rmdir .");
    daemon.freezeRuntimeMonitors();
  });
});
