import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { ClaudeCodeBackend, CLAUDE_DANGEROUS_COMMAND_PROMPT, claudeDangerousCommandPromptState } from "../src/backend/claude-code.js";
import { Daemon } from "../src/daemon.js";
import { claudeTranscriptRecord } from "../src/transcript-records.js";

const WARNING = "Dangerous rm operation on possibly-empty variable path: rewrite it as \"${TARGET:?}\"/* or use a literal path";
const QUESTION = "Do you want to proceed?";
// #4745 review P2: the keyed entries need the shell card's own header (its top rule, then "Bash command") above the question.
const CARD_TOP = ["─".repeat(40), " Bash command"];
const DANGER_YES = [
  ...CARD_TOP,
  " command preview: rm -rf -- \"$TARGET\"/*",
  WARNING,
  QUESTION,
  " ❯ 1. Yes",
  "   2. No",
  " Esc to cancel",
].join("\n");
const DANGER_NO = DANGER_YES.replace(" ❯ 1. Yes", "   1. Yes").replace("   2. No", " ❯ 2. No");
const DANGER_UNKNOWN = DANGER_YES.replace(" ❯ 1. Yes", "   1. Yes").replace("   2. No", "   2. No");
const DANGER_THREE_OPTIONS = DANGER_YES.replace("   2. No", "   2. Yes\n   3. No");
const DANGER_REVERSED = DANGER_YES.replace(" ❯ 1. Yes", " ❯ 1. No").replace("   2. No", "   2. Yes");
// A hint row sits between the question and the options: adjacency must reject
// it, while a relaxed downward-search for option rows below the question would
// wrongly match the canonical Yes/No pair underneath.
const DANGER_NONADJACENT_OPTIONS = [
  " command preview: rm -rf -- \"$TARGET\"/*",
  WARNING,
  QUESTION,
  " Use ↑↓ to navigate, Enter to select",
  " ❯ 1. Yes",
  "   2. No",
  " Esc to cancel",
].join("\n");
const READY = "──────────\n❯\n──────────\n  ok";

const dirs: string[] = [];
afterEach(() => {
  vi.useRealTimers();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

// Prism #5165 P1: the Yes-cursor menu gets Down only, Enter on a later poll that sees No. The notice tests below start on No
// (one Enter, as before); the Yes path has its own tests.
function makeDaemon(initialPane = DANGER_NO) {
  const dir = mkdtempSync(join(tmpdir(), "agend-danger-dialog-")); dirs.push(dir);
  writeFileSync(join(dir, "window-id"), "@9");
  const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const daemon = new Daemon("danger-dialog-test", {
    working_directory: "/tmp",
    backend: "claude-code",
    restart_policy: { max_retries: 0, backoff: "linear", reset_after: 0 },
    context_guardian: { grace_period_ms: 600_000, max_age_hours: 0 },
    hang_detector: { enabled: false, timeout_minutes: 10, idle_debounce_ms: 10 },
    log_level: "silent",
  } as any, dir, false, new ClaudeCodeBackend(dir), undefined, { child: () => logger } as any) as any;
  const state = { pane: initialPane };
  const keys: string[] = [];
  const tmux = {
    capturePane: vi.fn(async () => state.pane),
    isWindowAlive: vi.fn(async () => true),
    sendSpecialKey: vi.fn(async (key: string) => {
      keys.push(key);
      if (key === "Down" && state.pane === DANGER_YES) state.pane = DANGER_NO;   // Claude moves the cursor to No
      else if (key === "Enter" && state.pane === DANGER_NO) state.pane = READY;
      return true;
    }),
    pasteText: vi.fn(async () => true),
    pasteBuffer: vi.fn(async () => true),
    getWindowId: () => "@9",
    getLastPasteError: () => null,
    isLastPasteFailureRecoverable: () => true,
    getLastSendSpecialKeyError: () => null,
  };
  daemon.tmux = tmux;
  const submitSystemPaste = daemon.submitSystemPaste.bind(daemon);
  daemon.submitSystemPaste = vi.fn(async () => true);
  daemon.controlClient = { isIdle: () => true, waitUntilIdle: async () => true };
  return { daemon, state, keys, tmux, logger, submitSystemPaste };
}

function repaintAfterDenial() {
  const rig = makeDaemon();
  rig.tmux.capturePane.mockImplementation(async () => {
    if (rig.tmux.capturePane.mock.calls.length === 3) rig.daemon.instanceStateLastOutputAt = Date.now();
    return rig.state.pane;
  });
  rig.daemon.startErrorMonitor();
  return rig;
}

describe("Claude dangerous-command prompt recognition", () => {
  it("requires the question, canonical Yes/No menu, selector, and bottom Esc footer", () => {
    expect(CLAUDE_DANGEROUS_COMMAND_PROMPT.test(DANGER_YES)).toBe(true);
    expect(claudeDangerousCommandPromptState(DANGER_YES)).toEqual({ active: true, cursor: "yes" });
    expect(claudeDangerousCommandPromptState(DANGER_NO)).toEqual({ active: true, cursor: "no" });
    expect(claudeDangerousCommandPromptState(DANGER_UNKNOWN)).toEqual({ active: true, cursor: "unknown" });
    expect(claudeDangerousCommandPromptState(DANGER_THREE_OPTIONS).active).toBe(false);
    expect(claudeDangerousCommandPromptState(DANGER_REVERSED)).toEqual({ active: true, cursor: "unknown" });
    expect(claudeDangerousCommandPromptState(`${DANGER_YES}\n❯ ordinary prompt`)).toEqual({ active: false, cursor: "unknown" });
  });

  it("rejects options separated from the question by a hint row", () => {
    // Pins the adjacency requirement: the canonical Yes/No pair is present
    // below, but not immediately under the question, so this is not the live
    // menu. Relaxing back to a downward-search for option rows would wrongly
    // match it (equivalent mutation that used to stay green).
    expect(claudeDangerousCommandPromptState(DANGER_NONADJACENT_OPTIONS)).toEqual({ active: false, cursor: "unknown" });
  });

  it("does not match prose or code that quotes the warning", () => {
    const prose = "The program printed: Do you want to proceed? 1. Yes / 2. No";
    expect(claudeDangerousCommandPromptState(prose).active).toBe(false);
    expect(claudeDangerousCommandPromptState("const x = 'Do you want to proceed?';\n1. Yes\n2. No\nEsc to cancel").active).toBe(false);
  });
});

describe("runtime dangerous-command self-heal", () => {
  it("on Yes: Down only; Enter on the next poll whose fresh screen shows No; then one system notice (Prism #5165 P1)", async () => {
    vi.useFakeTimers();
    const { daemon, keys } = makeDaemon(DANGER_YES);
    daemon.startErrorMonitor();
    await vi.advanceTimersByTimeAsync(5_500);
    expect(keys).toEqual(["Down"]);
    expect(daemon.submitSystemPaste).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(keys).toEqual(["Down", "Enter"]);
    expect(daemon.submitSystemPaste).toHaveBeenCalledOnce();
    daemon.freezeRuntimeMonitors();
  });

  it("a Down Claude ignores (the cursor stays on Yes) never gets an Enter (Prism #5165 P1)", async () => {
    vi.useFakeTimers();
    const { daemon, keys, tmux, state } = makeDaemon(DANGER_YES);
    tmux.sendSpecialKey.mockImplementation(async (key: string) => { keys.push(key); return true; });   // the screen never changes
    daemon.startErrorMonitor();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(state.pane).toBe(DANGER_YES);
    expect(keys.length).toBeGreaterThan(0);
    expect(keys.every(k => k === "Down")).toBe(true);
    expect(daemon.submitSystemPaste).not.toHaveBeenCalled();
    daemon.freezeRuntimeMonitors();
  });

  it("on No: Enter, verifies the menu is gone, and injects one system notice", async () => {
    vi.useFakeTimers();
    const { daemon, keys, tmux } = makeDaemon();
    daemon.startErrorMonitor();
    await vi.advanceTimersByTimeAsync(5_500);
    expect(keys).toEqual(["Enter"]);
    expect(tmux.capturePane.mock.calls.length).toBeGreaterThanOrEqual(3); // scan, in-lock re-read, post-key proof
    expect(daemon.submitSystemPaste).toHaveBeenCalledOnce();
    expect(daemon.submitSystemPaste.mock.calls[0][0]).toContain("[system:dangerous-command-blocked]");
    expect(daemon.submitSystemPaste.mock.calls[0][0]).not.toContain("rm -rf");
    daemon.freezeRuntimeMonitors();
  });

  it("delivers one notice on a later scan after a background repaint invalidated the denial capture", async () => {
    vi.useFakeTimers();
    const { daemon, keys, logger } = repaintAfterDenial();
    try {
      await vi.advanceTimersByTimeAsync(5_500);
      expect(keys).toEqual(["Enter"]);
      expect(daemon.submitSystemPaste).not.toHaveBeenCalled();
      expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ reason: "capture-watermark" }), expect.any(String));
      claudeTranscriptRecord({
        type: "user",
        timestamp: new Date().toISOString(),
        origin: { kind: "task-notification", producer: "session-task" },
        message: { role: "user", content: "Background task completed" },
      }, (...event) => { if (event[0] === "user_prompt") daemon.noteClaudePrompt(event[1]); });
      await vi.advanceTimersByTimeAsync(10_000);
      expect(daemon.submitSystemPaste).toHaveBeenCalledTimes(1);
      expect(keys).toEqual(["Enter"]);
    } finally { daemon.freezeRuntimeMonitors(); }
  });

  it.each(["on the first scan", "after a repaint"])("delivers the notice %s despite Claude's interrupt record", async (path) => {
    vi.useFakeTimers();
    const immediate = path === "on the first scan";
    const { daemon, keys } = immediate ? makeDaemon() : repaintAfterDenial();
    daemon.transcriptMonitor = {
      pollIncrement: vi.fn(async () => {
        claudeTranscriptRecord({
          type: "user",
          isSidechain: false,
          timestamp: new Date().toISOString(),
          message: { role: "user", content: [{ type: "text", text: "[Request interrupted by user for tool use]" }] },
        }, (...event) => { if (event[0] === "user_prompt") daemon.noteClaudePrompt(event[1]); });
        return true;
      }),
      stop: vi.fn(),
    };
    if (immediate) daemon.startErrorMonitor();
    try {
      await vi.advanceTimersByTimeAsync(5_500);
      expect(keys).toEqual(["Enter"]);
      if (!immediate) {
        expect(daemon.submitSystemPaste).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(5_000);
      }
      expect(daemon.transcriptMonitor.pollIncrement).toHaveBeenCalledOnce();
      expect(daemon.submitSystemPaste).toHaveBeenCalledOnce();
      await vi.advanceTimersByTimeAsync(5_000);
      expect(daemon.submitSystemPaste).toHaveBeenCalledOnce();
      expect(keys).toEqual(["Enter"]);
    } finally { daemon.freezeRuntimeMonitors(); }
  });

  // M-4268 (field, 12-08 22:08): Claude took a queued user message the moment the No interrupted the turn. The transcript
  // read right after the keys saw that prompt and the notice was retired without a log line: the agent saw only
  // "user doesn't want to proceed" and told the person they had stopped it.
  const newerPrompt = (daemon: any, text = "[user:p@web#1] queued while the command was pending") => claudeTranscriptRecord({
    type: "user",
    isSidechain: false,
    timestamp: new Date().toISOString(),
    message: { role: "user", content: [{ type: "text", text }] },
  }, (...record) => { if (record[0] === "user_prompt") daemon.noteClaudePrompt(record[1]); });

  it("delivers the notice once when Claude takes a queued message at the denial (first scan)", async () => {
    vi.useFakeTimers();
    const { daemon, keys, logger } = makeDaemon();
    daemon.transcriptMonitor = {
      pollIncrement: vi.fn(async () => {
        if (daemon.transcriptMonitor.pollIncrement.mock.calls.length === 1) {
          newerPrompt(daemon, "[Request interrupted by user for tool use]");
          newerPrompt(daemon);
        }
        return true;
      }),
      stop: vi.fn(),
    };
    daemon.startErrorMonitor();
    try {
      await vi.advanceTimersByTimeAsync(5_500);
      expect(keys).toEqual(["Enter"]);
      expect(daemon.submitSystemPaste).toHaveBeenCalledOnce();
      expect(daemon.submitSystemPaste.mock.calls[0][0]).toContain("[system:dangerous-command-blocked]");
      await vi.advanceTimersByTimeAsync(15_000);
      expect(daemon.submitSystemPaste).toHaveBeenCalledOnce();
      expect(keys).toEqual(["Enter"]);
      expect(logger.warn).not.toHaveBeenCalledWith(expect.anything(), "Safety dialog notice dropped");
    } finally { daemon.freezeRuntimeMonitors(); }
  });

  it.each(["transcript input", "managed input"])("still delivers the notice once after %s", async (event) => {
    vi.useFakeTimers();
    const { daemon, keys } = repaintAfterDenial();
    try {
      await vi.advanceTimersByTimeAsync(5_500);
      expect(daemon.submitSystemPaste).not.toHaveBeenCalled();
      if (event === "transcript input") newerPrompt(daemon, "A newer request");
      if (event === "managed input") daemon.rememberPaste("New request", daemon.spawnGeneration);
      await vi.advanceTimersByTimeAsync(15_000);
      expect(daemon.submitSystemPaste).toHaveBeenCalledOnce();
      expect(keys).toEqual(["Enter"]);
    } finally { daemon.freezeRuntimeMonitors(); }
  });

  it("waits while the box holds a draft, then delivers the notice once", async () => {
    vi.useFakeTimers();
    const { daemon, keys, state, tmux, logger, submitSystemPaste } = repaintAfterDenial();
    daemon.submitSystemPaste = submitSystemPaste;
    daemon.confirmSubmitted = vi.fn(async () => "submitted");
    let pastes = 0;
    tmux.pasteBuffer = vi.fn(async (text = "") => { pastes++; state.pane = READY.replace("❯", `❯ ${text.replaceAll("\n", "\n  ")}`); return true; });
    try {
      await vi.advanceTimersByTimeAsync(5_500);
      state.pane = READY.replace("❯", "❯ the person is typing");
      await vi.advanceTimersByTimeAsync(15_000);
      expect(pastes).toBe(0);
      expect(logger.warn).not.toHaveBeenCalledWith(expect.objectContaining({ reason: "composer-not-empty" }), expect.any(String));
      // M-4270: the wait is said once, not every scan.
      expect(logger.info.mock.calls.filter(([, msg]) => msg === "Safety dialog notice waiting for an empty input box")).toHaveLength(1);
      state.pane = READY;
      await vi.advanceTimersByTimeAsync(10_000);
      expect(pastes).toBe(1);
      expect(logger.info).toHaveBeenCalledWith(expect.objectContaining({ ageMs: expect.any(Number), submitted: true }), "Safety dialog notice delivered after a wait");
      expect(keys).toEqual(["Enter", "Enter"]);
      await vi.advanceTimersByTimeAsync(15_000);
      expect(pastes).toBe(1);
    } finally { daemon.freezeRuntimeMonitors(); }
  });

  // M-4270 (Fable on #4986): a pane that stays busy fails every 5 s scan the same way: one warn per reason per notice.
  it("warns once per reason while a busy pane holds the notice, then delivers it", async () => {
    vi.useFakeTimers();
    const { daemon, keys, state, tmux, logger, submitSystemPaste } = repaintAfterDenial();
    daemon.submitSystemPaste = submitSystemPaste;
    daemon.confirmSubmitted = vi.fn(async () => "submitted");
    let pastes = 0;
    tmux.pasteBuffer = vi.fn(async (text = "") => { pastes++; state.pane = READY.replace("❯", `❯ ${text.replaceAll("\n", "\n  ")}`); return true; });
    const followUps = () => logger.warn.mock.calls.filter(([, msg]) => msg === "Safety dialog notice follow-up failed");
    try {
      await vi.advanceTimersByTimeAsync(5_500);
      let busy = true;
      tmux.capturePane.mockImplementation(async () => {
        if (busy) daemon.instanceStateLastOutputAt = Date.now() + 1_000;
        return state.pane;
      });
      await vi.advanceTimersByTimeAsync(30_000);
      expect(pastes).toBe(0);
      expect(followUps()).toHaveLength(1);
      expect(followUps()[0][0]).toEqual(expect.objectContaining({ reason: "capture-watermark", ageMs: expect.any(Number) }));
      busy = false;
      await vi.advanceTimersByTimeAsync(10_000);
      expect(pastes).toBe(1);
      expect(keys).toEqual(["Enter", "Enter"]);
      expect(followUps()).toHaveLength(1);
      expect(logger.info).toHaveBeenCalledWith(expect.objectContaining({ submitted: true }), "Safety dialog notice delivered after a wait");
    } finally { daemon.freezeRuntimeMonitors(); }
  });

  // #4995 review: a possibly-sent paste after an earlier paste-failed of the same reason still gets its own warn.
  it("warns about a possibly-sent paste even after the same reason was logged", async () => {
    vi.useFakeTimers();
    const { daemon, logger, tmux, submitSystemPaste } = repaintAfterDenial();
    let pasteCount = 0;
    Object.assign(tmux, { lastInputWasNotSent: () => pasteCount === 1 });
    tmux.pasteBuffer = vi.fn(async (_text = "", opts?: { guard?: () => boolean }) => {
      if (opts?.guard && !opts.guard()) return false;
      pasteCount++;
      return false;
    });
    daemon.submitSystemPaste = submitSystemPaste;
    const followUps = () => logger.warn.mock.calls.filter(([, msg]) => msg === "Safety dialog notice follow-up failed").map(([f]) => f);
    try {
      await vi.advanceTimersByTimeAsync(40_000);
      expect(pasteCount).toBe(2);
      expect(followUps()).toEqual([
        expect.objectContaining({ reason: "paste-failed", mayHavePasted: false }),
        expect.objectContaining({ reason: "paste-failed", mayHavePasted: true }),
      ]);
    } finally { daemon.freezeRuntimeMonitors(); }
  });

  it("drops the notice after a respawn, and says so in the log", async () => {
    vi.useFakeTimers();
    const { daemon, keys, logger } = repaintAfterDenial();
    try {
      await vi.advanceTimersByTimeAsync(5_500);
      daemon.spawnGeneration++;
      await vi.advanceTimersByTimeAsync(10_000);
      expect(daemon.submitSystemPaste).not.toHaveBeenCalled();
      expect(keys).toEqual(["Enter"]);
      expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ reason: "pane-replaced" }), "Safety dialog notice dropped");
    } finally { daemon.freezeRuntimeMonitors(); }
  });

  it.each([true, false])("retries a failed paste only when the pane confirms it was not sent (%s)", async (notSent) => {
    vi.useFakeTimers();
    const { daemon, keys, logger, tmux, state, submitSystemPaste } = repaintAfterDenial();
    let pasteCount = 0;
    Object.assign(tmux, { lastInputWasNotSent: () => notSent && pasteCount === 1 });
    tmux.pasteBuffer = vi.fn(async (text = "", opts?: { guard?: () => boolean }) => {
      if (opts?.guard && !opts.guard()) return false;
      if (++pasteCount === 1) return false;
      state.pane = READY.replace("❯", `❯ ${text.replaceAll("\n", "\n  ")}`);
      return true;
    });
    daemon.submitSystemPaste = submitSystemPaste;
    daemon.confirmSubmitted = vi.fn(async () => "submitted");
    try {
      await vi.advanceTimersByTimeAsync(25_000);
      expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ reason: "paste-failed", mayHavePasted: !notSent }), expect.any(String));
      expect(pasteCount).toBe(notSent ? 2 : 1);
      expect(keys).toEqual(notSent ? ["Enter", "Enter"] : ["Enter"]);
    } finally { daemon.freezeRuntimeMonitors(); }
  });

  it("never submits a draft that replaced the notice between paste and Enter", async () => {
    vi.useFakeTimers();
    const { daemon, keys, tmux, state, submitSystemPaste } = repaintAfterDenial();
    tmux.pasteBuffer.mockImplementation(async () => {
      state.pane = READY.replace("❯", "❯ A newer draft");
      return true;
    });
    daemon.submitSystemPaste = submitSystemPaste;
    try {
      await vi.advanceTimersByTimeAsync(25_000);
      expect(tmux.pasteBuffer).toHaveBeenCalledOnce();
      expect(keys).toEqual(["Enter"]);
    } finally { daemon.freezeRuntimeMonitors(); }
  });

  it("confirms an already-selected No with Enter only", async () => {
    vi.useFakeTimers();
    const { daemon, keys } = makeDaemon(DANGER_NO);
    daemon.startErrorMonitor();
    await vi.advanceTimersByTimeAsync(5_500);
    expect(keys).toEqual(["Enter"]);
    expect(daemon.submitSystemPaste).toHaveBeenCalledOnce();
    daemon.freezeRuntimeMonitors();
  });

  // M-4433 / Prism #5165 P2: Esc needs Claude's own warning in its place (the `│` block after the command box); this
  // synthetic menu has none, so it is held for a person with no key. The live layout's unknown cursor (with the warning) is
  // cancelled with Esc: tests/claude-danger-report-hint-m4414.test.ts.
  it("holds an unknown cursor without Claude's warning in place and never risks selecting Yes", async () => {
    vi.useFakeTimers();
    const { daemon, keys } = makeDaemon(DANGER_UNKNOWN);
    daemon.startErrorMonitor();
    await vi.advanceTimersByTimeAsync(11_000);
    expect(keys).toEqual([]);
    expect(daemon.submitSystemPaste).not.toHaveBeenCalled();
    daemon.freezeRuntimeMonitors();
  });

  // Prism #5165 P2: the budget belongs to the request. A different dangerous command painted straight over an exhausted one
  // (no clear frame between) gets its own Enter.
  it("a different request on the same menu shape gets a fresh attempt after the first one's budget is spent", async () => {
    vi.useFakeTimers();
    const { daemon, keys, tmux, state } = makeDaemon();
    tmux.sendSpecialKey.mockImplementation(async (key: string) => { keys.push(key); return true; });
    daemon.startErrorMonitor();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(keys).toEqual(["Enter", "Enter", "Enter"]);
    state.pane = DANGER_NO.replace("command preview: rm -rf -- \"$TARGET\"/*", "command preview: rm -rf -- \"$OTHER\"/*");
    await vi.advanceTimersByTimeAsync(6_000);
    expect(keys).toEqual(["Enter", "Enter", "Enter", "Enter"]);
    // …and its own budget: up to 3 sends of its own, not what is left of the first one's.
    await vi.advanceTimersByTimeAsync(60_000);
    expect(keys).toEqual(["Enter", "Enter", "Enter", "Enter", "Enter", "Enter"]);
    daemon.freezeRuntimeMonitors();
  });

  // Prism #5165 P2: a key Claude swallowed is not a denial. The prompt is then resolved by a person: no "it did not run".
  it("an ignored No followed by a person's own resolution sends no denial notice", async () => {
    vi.useFakeTimers();
    const { daemon, keys, tmux, state, logger } = makeDaemon();
    tmux.sendSpecialKey.mockImplementation(async (key: string) => { keys.push(key); return true; });   // never takes
    daemon.startErrorMonitor();
    await vi.advanceTimersByTimeAsync(5_500);
    expect(keys).toEqual(["Enter"]);
    state.pane = READY;                                       // the person answered it themselves (no key of ours did it)
    await vi.advanceTimersByTimeAsync(20_000);
    expect(daemon.submitSystemPaste).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ reason: "denial-unconfirmed" }), "Safety dialog notice dropped");
    daemon.freezeRuntimeMonitors();
  });

  it("re-sends the declining Enter on the same menu at most 3 times in all, never anything else", async () => {
    vi.useFakeTimers();
    const { daemon, keys, tmux } = makeDaemon();
    // The fake tmux accepts the key but leaves the menu painted, modelling a slow/failed Claude repaint. Prism #5165 P1:
    // Enter on No (every meaning declines) is retrySafe — at most 3 sends while the same menu stays, never Down or Yes.
    tmux.sendSpecialKey.mockImplementation(async (key: string) => { keys.push(key); return true; });
    daemon.startErrorMonitor();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(keys).toEqual(["Enter", "Enter", "Enter"]);
    expect(daemon.submitSystemPaste).not.toHaveBeenCalled();
    daemon.freezeRuntimeMonitors();
  });

  it("waits for every menu variant after Down when the first Enter is swallowed", async () => {
    vi.useFakeTimers();
    const { daemon, keys, state } = makeDaemon();
    let enters = 0;
    daemon.tmux.sendSpecialKey.mockImplementation(async (key: string) => {
      keys.push(key);
      if (key === "Down") state.pane = DANGER_NO;
      if (key === "Enter" && ++enters >= 2) state.pane = READY;
      return true;
    });
    daemon.startErrorMonitor();
    await vi.advanceTimersByTimeAsync(5_500);
    expect(keys).toEqual(["Enter"]);
    expect(daemon.submitSystemPaste).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(5_500);
    expect(keys).toEqual(["Enter", "Enter"]);
    expect(daemon.submitSystemPaste).toHaveBeenCalledOnce();
    daemon.freezeRuntimeMonitors();
  });

  it("does not answer a normal transcript containing the same words", async () => {
    vi.useFakeTimers();
    const { daemon, keys } = makeDaemon("The docs say: Do you want to proceed?\n1. Yes\n2. No\nEsc to cancel\n❯");
    daemon.startErrorMonitor();
    await vi.advanceTimersByTimeAsync(5_500);
    expect(keys).toEqual([]);
    expect(daemon.submitSystemPaste).not.toHaveBeenCalled();
    daemon.freezeRuntimeMonitors();
  });

  it("keeps the execution state edge and auto-pause suppressed while input is blocked", () => {
    const { daemon, logger } = makeDaemon(DANGER_YES);
    daemon.inputBlockedDialogKey = "claude-dangerous-command";
    daemon.instanceState = "working";
    daemon.autoPauseController.observe = vi.fn(() => true);
    daemon.hangDetector = { emit: vi.fn() };
    // Pending work present: without the input-blocked early return below,
    // this stuck pane would warn AND emit. The warn is the observable that
    // pins the suppression — the emit spy alone is fake-green (an earlier
    // no-pending-work return fires first and guards nothing).
    daemon.pendingWork.recordInbound();
    daemon.applyInstanceStateSnapshot({
      state: "idle", unchangedForMs: 4_000, stateChangedAt: 1, observedAt: 2,
    });
    expect(daemon.instanceState).toBe("working");
    expect(daemon.autoPauseController.observe).not.toHaveBeenCalled();
    daemon.handleStuckTransition(DANGER_YES, {
      state: "stuck", unchangedForMs: 60_000, stateChangedAt: 1, observedAt: 2,
    }, /❯/);
    expect(daemon.hangDetector.emit).not.toHaveBeenCalled();
    expect(logger.warn).not.toHaveBeenCalled();
  });
});
