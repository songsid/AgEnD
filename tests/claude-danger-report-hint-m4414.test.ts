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
  it("the live 2.1.345 subagent card is moved to No (Down; Enter on a later poll that sees No), never held", () => {
    expect(claudeDangerousCommandPromptState(live)).toEqual({ active: true, cursor: "yes" });
    const entries = acting(live);
    expect(entries.map(d => d.description)).toEqual(["Claude dangerous-command prompt — select No"]);
    expect(entries[0]!.keys).toEqual(["Down"]);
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
import { claudeClippedDangerNotice, claudeDangerousBlockedNotice, claudeDangerousCancelCard, claudeDangerWarning } from "../src/backend/claude-code.js";
import { Daemon } from "../src/daemon.js";

const main346 = readFileSync(new URL("./fixtures/claude-2.1.346-bypass-dangerous-rm-prompt.pane.txt", import.meta.url), "utf8");
const TAIL = "Do not retry it or rewrite it to get past the guard. Delete with literal paths in a separate command, move the files to the trash or recycle bin, or ask the person to run it themselves.";

describe("M-4433: the notice is code-owned words with recognised metadata only (Prism #5165 P2, Fable)", () => {
  const notice = (who: string, flagged: string | null) => "[system:dangerous-command-blocked]\n" + [
    `AgEnD's safety guard refused a dangerous command from ${who}. The person did not decline it, and it did not run.`,
    ...(flagged ? [flagged] : []), TAIL].join(" ");
  // #5165: a real Claude composer (2.1.345, 2.1.346) collapses a pasted 4-line notice to "[Pasted text #1 +3 lines]" and
  // the delivery's Enter is then withheld; 2 lines stay expanded. Every variant is exactly two lines.
  it("every variant is exactly two lines (a real composer collapses longer pastes)", () => {
    const variants = [live, main346, "no prompt here", live.replace("Dangerous rmdir operation", "Dangerous zzz operation"),
      live.replace(/ · from the general-purpose agent/, "")];
    for (const p of variants) expect(claudeDangerousBlockedNotice(p).split("\n")).toHaveLength(2);
  });
  it("a subagent's prompt (the live screen)", () => {
    expect(claudeDangerousBlockedNotice(live)).toBe(notice("your general-purpose subagent", "Claude Code flagged it as a dangerous `rmdir` operation."));
  });
  it("the main agent's own prompt (real 2.1.346 capture)", () => {
    expect(claudeDangerousBlockedNotice(main346)).toBe(notice("you", "Claude Code flagged it as a removal it couldn't read safely."
      .replace("a removal it couldn't read safely", "a dangerous `rm` operation")));
  });
  it("nothing the agent, the subagent or the command wrote reaches it: sentinels in the description and the warning", () => {
    const SENT = "SENTINEL-tok-9f2c";
    const planted = live.replace("Remove my scratch diff dumps and confirm worktree is untouched", `Remove ${SENT} /secret/${SENT}`)
      .replace("Dangerous rmdir operation on '.':", `Dangerous rmdir operation on '/home/${SENT}':`);
    const text = claudeDangerousBlockedNotice(planted);
    expect(text).not.toContain(SENT);
    expect(text).not.toContain("Remove");
    for (const w of ["rm -f", ".fm-diff.txt", "git status", "/home/user", "Dangerous rmdir operation on"]) expect(text, w).not.toContain(w);
    // An unknown op word or an odd subagent name falls back to code-owned words.
    expect(claudeDangerousBlockedNotice(live.replace("Dangerous rmdir operation", `Dangerous ${SENT.toLowerCase().replace(/[^a-z]/g, "")} operation`)))
      .toContain("Claude Code flagged it as a removal it couldn't read safely.");
    expect(claudeDangerousBlockedNotice(live.replace("from the general-purpose agent", `from the ${SENT} agent`))).toContain("from your subagent.");
  });
  it("no recognised warning: the flagged line is left out", () => {
    expect(claudeDangerousBlockedNotice("no prompt here")).toBe(notice("you", null));
  });
  it("every auto-answering danger entry that ends a prompt builds its notice from the answered screen", () => {
    const answering = (backend.getRuntimeDialogs() as any[]).filter(d => d.interactionKind === "dangerous_command" && d.postDismissNotice);
    expect(answering.map(d => d.description)).toEqual(["Claude dangerous-command prompt — confirm No",
      "Claude dangerous-command prompt (choices not readable) — cancel with Esc, never Yes",
      "Claude dangerous-command prompt (too long to show in full) — cancel with Esc, never Yes"]);
    // #5906: that last one has its own words, as the card's title (whose command it was) is off the screen.
    expect(answering.map(d => d.postDismissNotice.build)).toEqual([claudeDangerousBlockedNotice, claudeDangerousBlockedNotice, claudeClippedDangerNotice]);
  });
});

describe("M-4433: Claude's danger warning is identified in its place (Prism #5165 P2)", () => {
  it("the live screen and the 2.1.346 capture: their own warnings", () => {
    expect(claudeDangerWarning(live)).toEqual({ op: "rmdir" });
    expect(claudeDangerWarning(main346)).toEqual({ op: "rm" });
  });
  it("the word alone, out of place, or with no command box is not a warning", () => {
    expect(claudeDangerWarning(live.replace(/^╌+$/gm, ""))).toBeNull();                                    // no command box
    const moved = live.replace(" │ Dangerous rmdir operation", " This is dangerous: Dangerous rmdir operation");
    expect(claudeDangerWarning(moved)).toBeNull();                                                          // not the │ block
    const described = live.replace("Remove my scratch diff dumps", "Avoid a dangerous removal of my diff dumps")
      .replace(" │ Dangerous rmdir operation on '.': Claude Code can't follow the directory changes in this command, so it can't tell", " │ Some other note")
      .replace(" │ what that would remove", " │ about this command");
    expect(claudeDangerWarning(described)).toBeNull();                                                      // the word only in the description
    expect(claudeDangerWarning(live.replace(" Remove my scratch diff dumps", " Tool use\n Remove my scratch diff dumps"))).toBeNull();
    // Other text between the warning and the question: not Claude's warning block in its place.
    expect(claudeDangerWarning(live.replace(" │ what that would remove\n", " │ what that would remove\n An extra line of something else\n"))).toBeNull();
    // A card that is only a `│` warning, with no title or command box above it.
    const bare = ["─".repeat(60), " │ Dangerous rm operation on '/x'", "", " Do you want to proceed?", " ❯ 1. Yes", "   2. No", "", " esc to cancel"].join("\n");
    expect(claudeDangerWarning(bare)).toBeNull();
    // Prism #5165 P2: no shell title, the box and the warning intact — not proven: no warning, no Esc, no Cancel card.
    const untitled = live.replace(/^ Bash command · from the general-purpose agent.*$/m, "");
    expect(claudeDangerWarning(untitled)).toBeNull();
    const untitledNoCursor = untitled.replace(" ❯ 1. Yes", "   1. Yes");
    expect(acting(untitledNoCursor).every(d => (d.keys ?? []).length === 0)).toBe(true);
    expect(claudeDangerousCancelCard(untitledNoCursor)).toBeNull();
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
    expect(card).toMatchObject({ kind: "question", options: [{ n: 1, title: "No", submitKey: "Escape" }], noSkip: true, humanOnly: true });
    expect(card.question).toContain("Do you want to proceed?");
    expect(JSON.stringify(card)).not.toMatch(/"title":"Yes/);
    expect(claudeDangerousCancelCard("no prompt here")).toBeNull();
    // The shared footer alone is not enough: an unproven card without Claude's warning gets no Cancel card (it stays held).
    const plain = unproven.replace(" │ Dangerous rmdir operation on '.': Claude Code can't follow the directory changes in this command, so it can't tell", " │ A note")
      .replace(" │ what that would remove", " │ about it");
    expect(claudeDangerousCancelCard(plain)).toBeNull();
  });
});

describe("M-4433: the daemon pastes the notice built from the screen it answered", () => {
  const dirs: string[] = [];
  afterEach(() => { vi.useRealTimers(); for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
  const onNo = (p: string) => p.replace(" ❯ 1. Yes\n   2. No", "   1. Yes\n ❯ 2. No");
  const READY = "──────────\n❯\n──────────\n  ok";
  function rig(start: string) {
    const dir = mkdtempSync(join(tmpdir(), "agend-m4433-")); dirs.push(dir);
    writeFileSync(join(dir, "window-id"), "@9");
    const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const daemon = new Daemon("m4433", { working_directory: "/tmp", backend: "claude-code", restart_policy: { max_retries: 0, backoff: "linear", reset_after: 0 },
      context_guardian: { grace_period_ms: 600_000, max_age_hours: 0 }, hang_detector: { enabled: false, timeout_minutes: 10, idle_debounce_ms: 10 }, log_level: "silent",
    } as any, dir, false, new ClaudeCodeBackend(dir), undefined, { child: () => logger } as any) as any;
    const state = { pane: start, after: READY }, keys: string[] = [];
    daemon.tmux = { capturePane: vi.fn(async () => state.pane), isWindowAlive: vi.fn(async () => true),
      sendSpecialKey: vi.fn(async (k: string) => {
        keys.push(k);
        if (k === "Down" && /❯ 1\. Yes/.test(state.pane)) state.pane = onNo(state.pane);       // Claude moves the cursor to No
        else if (k === "Enter" && /❯ 2\. No/.test(state.pane)) state.pane = state.after;
        return true;
      }),
      pasteText: vi.fn(async () => true), pasteBuffer: vi.fn(async () => true), getWindowId: () => "@9", getLastPasteError: () => null,
      isLastPasteFailureRecoverable: () => true, getLastSendSpecialKeyError: () => null };
    const realPaste = daemon.submitSystemPaste.bind(daemon);
    daemon.submitSystemPaste = vi.fn(async () => true);
    daemon.controlClient = { isIdle: () => true, waitUntilIdle: async () => true };
    return { daemon, state, keys, realPaste };
  }
  it("the live subagent prompt: Down, then Enter on the next poll, then one notice naming the subagent, with no command text", async () => {
    vi.useFakeTimers();
    const { daemon, keys } = rig(live);
    daemon.startErrorMonitor();
    await vi.advanceTimersByTimeAsync(5_500);
    expect(keys).toEqual(["Down"]);
    expect(daemon.submitSystemPaste).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(6_000);
    expect(keys).toEqual(["Down", "Enter"]);
    expect(daemon.submitSystemPaste).toHaveBeenCalledOnce();
    expect(daemon.submitSystemPaste.mock.calls[0][0]).toBe(claudeDangerousBlockedNotice(onNo(live)));
    expect(daemon.submitSystemPaste.mock.calls[0][0]).not.toContain("rmdir .");
    daemon.freezeRuntimeMonitors();
  });
  it("two denials while the input box is occupied: both reach the agent, in one message (Prism #5165 P2)", async () => {
    vi.useFakeTimers();
    const { daemon, state, keys, realPaste } = rig(onNo(live));
    // The real paste path (it waits for an empty box); the pastes are what tmux was given.
    daemon.submitSystemPaste = realPaste;
    daemon.confirmSubmitted = vi.fn(async () => "submitted");
    const pastes: string[] = [];
    daemon.tmux.pasteBuffer = vi.fn(async (text = "") => { pastes.push(text); state.pane = READY.replace("❯", `❯ ${text.replaceAll("\n", "\n  ")}`); return true; });
    const draft = READY.replace("❯", "❯ the person is typing");
    state.after = draft;                                     // after the first No the box holds a draft: the notice waits
    daemon.startErrorMonitor();
    await vi.advanceTimersByTimeAsync(5_500);
    expect(keys).toEqual(["Enter"]);
    expect(pastes).toEqual([]);
    state.pane = onNo(main346); state.after = draft;         // a second dangerous command, the main agent's own
    await vi.advanceTimersByTimeAsync(5_500);
    expect(keys).toEqual(["Enter", "Enter"]);
    expect(pastes).toEqual([]);
    state.pane = READY;                                      // the box is empty again
    await vi.advanceTimersByTimeAsync(10_000);
    expect(pastes).toHaveLength(1);
    const sent = pastes[0]!;
    // Fable #5165: one tag line, then both refusals on the second line: still two lines, so a real composer keeps it
    // expanded (a longer paste collapses and its Enter would be withheld).
    const body = (n: string) => n.slice(n.indexOf("\n") + 1);
    expect(sent.split("\n")).toHaveLength(2);
    expect(sent).toBe(`${claudeDangerousBlockedNotice(onNo(live))} ${body(claudeDangerousBlockedNotice(onNo(main346)))}`);
    daemon.freezeRuntimeMonitors();
  });
  // Prism #5165 P2 (round 3): the Esc fallback takes title variants SHELL_TITLE does not, so its request identity must
  // still tell two such cards apart: a different command painted straight over an exhausted one gets its own Esc budget.
  it("Esc on a title variant: a different request gets a fresh attempt and its own budget", async () => {
    vi.useFakeTimers();
    const variant = live.replace(/^ Bash command · from the general-purpose agent.*$/m, " Bash command   (some new layout)");
    const { daemon, state, keys } = rig(variant);
    daemon.tmux.sendSpecialKey = vi.fn(async (k: string) => { keys.push(k); return true; });   // Claude swallows every key
    daemon.startErrorMonitor();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(keys).toEqual(["Escape", "Escape", "Escape"]);
    state.pane = variant.replace('echo "removed empty dir"', 'echo "gone"');                  // another command, no clear frame
    await vi.advanceTimersByTimeAsync(6_000);
    expect(keys).toEqual(["Escape", "Escape", "Escape", "Escape"]);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(keys).toEqual(Array(6).fill("Escape"));
    daemon.freezeRuntimeMonitors();
  });
  // Prism #5165 P2 (round 4): A's No takes and the very next capture is a different dangerous prompt B (no unblocked frame
  // between). B on screen proves A went away: A's denial is confirmed though B still blocks the paste; both are reported.
  it("A→B→idle: the first denial is not lost when the next prompt is already up", async () => {
    vi.useFakeTimers();
    const { daemon, state, keys } = rig(onNo(live));
    state.after = onNo(main346);                              // A's Enter takes; B is painted at once
    daemon.startErrorMonitor();
    await vi.advanceTimersByTimeAsync(5_500);
    expect(keys).toEqual(["Enter"]);
    expect(daemon.submitSystemPaste).not.toHaveBeenCalled();
    state.after = READY;                                      // B's Enter takes; the agent is idle
    await vi.advanceTimersByTimeAsync(10_000);
    expect(keys).toEqual(["Enter", "Enter"]);
    expect(daemon.submitSystemPaste).toHaveBeenCalledOnce();
    const sent: string = daemon.submitSystemPaste.mock.calls[0][0];
    const body = (n: string) => n.slice(n.indexOf("\n") + 1);
    expect(sent.split("\n")).toHaveLength(2);                            // one tag line; both refusals on line 2
    expect(sent).toContain(claudeDangerousBlockedNotice(onNo(live)));      // A: the subagent's rmdir
    expect(sent).toContain(body(claudeDangerousBlockedNotice(onNo(main346))));   // B: the main agent's own
    expect(claudeDangerousBlockedNotice(onNo(live))).not.toBe(claudeDangerousBlockedNotice(onNo(main346)));
    daemon.freezeRuntimeMonitors();
  });
  // …while the same request still on screen after the key (Claude ignored it) proves nothing: no notice for it.
  it("the same request still up after the key, then the person resolves it: no notice", async () => {
    vi.useFakeTimers();
    const { daemon, state, keys } = rig(onNo(live));
    daemon.tmux.sendSpecialKey = vi.fn(async (k: string) => { keys.push(k); return true; });   // ignored
    daemon.startErrorMonitor();
    await vi.advanceTimersByTimeAsync(5_500);
    expect(keys).toEqual(["Enter"]);
    state.pane = READY;
    await vi.advanceTimersByTimeAsync(20_000);
    expect(daemon.submitSystemPaste).not.toHaveBeenCalled();
    daemon.freezeRuntimeMonitors();
  });
  // Prism #5165 P2 (round 5): an ignored No, then a repaint of the SAME card with its title and top border clipped (the
  // question, choices and footer still there): a shorter fingerprint, not a different request. Then the person resolves
  // it: no denial.
  it("an ignored No, then a partial repaint of the same card, then the person resolves it: no notice", async () => {
    vi.useFakeTimers();
    const full = onNo(live), rows = full.split("\n");
    const clipped = rows.slice(rows.findIndex(r => /^╌{10,}/.test(r))).join("\n");   // from the command box down
    expect(clipped).toContain("Do you want to proceed?");
    expect(clipped).not.toContain("Bash command");
    const { daemon, state, keys } = rig(full);
    daemon.tmux.sendSpecialKey = vi.fn(async (k: string) => {
      keys.push(k);
      if (k === "Enter" && state.pane === full) state.pane = clipped;                         // ignored; Claude repaints
      return true;
    });
    daemon.startErrorMonitor();
    await vi.advanceTimersByTimeAsync(5_500);
    expect(keys).toEqual(["Enter"]);
    expect(state.pane).toBe(clipped);
    state.pane = READY;                                       // the person resolved it themselves
    await vi.advanceTimersByTimeAsync(20_000);
    expect(daemon.submitSystemPaste).not.toHaveBeenCalled();
    daemon.freezeRuntimeMonitors();
  });
  // …and a next screen whose request cannot be read (a cold-resume prompt has no command card) is ambiguous: A stays
  // unconfirmed, and when that dialog is dismissed nothing is reported for A.
  it("A's key, then at once a blocking dialog with no readable request: ambiguous, no notice", async () => {
    vi.useFakeTimers();
    const coldResume = readFileSync(new URL("./fixtures/claude-2.1.322-cold-resume-live-summary-newfocus.pane.txt", import.meta.url), "utf8");
    const { daemon, state, keys } = rig(onNo(live));
    daemon.tmux.sendSpecialKey = vi.fn(async (k: string) => {
      keys.push(k);
      if (k === "Enter" && /❯ 2\. No/.test(state.pane)) state.pane = coldResume;
      else if (k === "Escape" && state.pane === coldResume) state.pane = READY;
      return true;
    });
    daemon.startErrorMonitor();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(keys).toEqual(["Enter", "Escape"]);
    expect(state.pane).toBe(READY);
    expect(daemon.submitSystemPaste).not.toHaveBeenCalled();
    daemon.freezeRuntimeMonitors();
  });
  // Prism #5165 P2 (round 3): only the denial's own key can confirm it. An ignored No, then the person resolves that
  // prompt and another auto-answered dialog (a cold-resume prompt) is dismissed: still no "it did not run".
  it("an ignored No is not confirmed by another dialog's verified dismissal", async () => {
    vi.useFakeTimers();
    const coldResume = readFileSync(new URL("./fixtures/claude-2.1.322-cold-resume-live-summary-newfocus.pane.txt", import.meta.url), "utf8");
    const { daemon, state, keys } = rig(onNo(live));
    daemon.tmux.sendSpecialKey = vi.fn(async (k: string) => {
      keys.push(k);
      if (k === "Escape" && state.pane === coldResume) state.pane = READY;                    // only the cold-resume key takes
      return true;
    });
    daemon.startErrorMonitor();
    await vi.advanceTimersByTimeAsync(5_500);
    expect(keys).toEqual(["Enter"]);
    state.pane = coldResume;                                  // the person answered the danger prompt; another dialog came up
    await vi.advanceTimersByTimeAsync(30_000);
    expect(keys).toEqual(["Enter", "Escape"]);
    expect(state.pane).toBe(READY);
    expect(daemon.submitSystemPaste).not.toHaveBeenCalled();
    daemon.freezeRuntimeMonitors();
  });
});
