import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { MuseBackend, museSessionCwd } from "../src/backend/muse.js";
import { createBackend } from "../src/backend/factory.js";
import { KNOWN_BACKENDS } from "../src/config-validator.js";
import { backendSupportsSteer } from "../src/steer-capability.js";
import { PaneStateMachine } from "../src/daemon.js";
import type { CliBackend, CliBackendConfig } from "../src/backend/types.js";

/**
 * Frames captured from live muse 1.3.0 sessions on 2026-09-22, not invented.
 *
 * The thing they establish: the input row `❯` is on screen in BOTH of them. A
 * TUI that keeps its prompt visible while it works makes the ready pattern
 * constant-true, so without a busy marker the daemon can never see the instance
 * as working — no hang detection, and a frozen CLI reported as idle.
 */
const WORKING = [
  "  Muse Code 1.3.0",
  "❯ Write a haiku about tmux. Nothing else.",
  "◇ Thinking (2s · esc to interrupt)",
  "────────────────────────────────────────────",
  "❯",
  "────────────────────────────────────────────",
  "  muse-spark-1.3-contributor · high · /t/c/scratchpad/muse-probe · Launch overrides",
].join("\n");

/**
 * The same session one frame later. Note `◆ Panes split the dark screen`: a
 * FINISHED answer wears the same glyph a working line does, which is why the
 * busy pattern cannot be anchored on the glyph.
 */
const IDLE = [
  "  Muse Code 1.3.0",
  "❯ Write a haiku about tmux. Nothing else.",
  "◆ Panes split the dark screen",
  "  Sessions linger through the night",
  "  Detached, work survives",
  "────────────────────────────────────────────",
  "❯",
  "────────────────────────────────────────────",
  "  muse-spark-1.3-contributor · high · /t/c/scratchpad/muse-probe · Launch overrides",
].join("\n");

/** The screen `--disable-approval` alone gets stuck on, verbatim. */
const TRUST = [
  "Do you trust this workspace?",
  "Workspace: /tmp/scratchpad/muse-probe",
  "Trusting allows project-local skills, rules, hooks, and plugin config to load before the model runs.",
  "Only trust this workspace when you trust its contents.",
  "> 1  Trust and continue",
  "  2  Quit",
  "Use Up/Down or 1/2, then Enter. Esc quits.",
].join("\n");

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

function makeBackend() {
  const instanceDir = mkdtempSync(join(tmpdir(), "agend-muse-"));
  dirs.push(instanceDir);
  return { backend: new MuseBackend(instanceDir), instanceDir };
}

function config(over: Partial<CliBackendConfig> = {}): CliBackendConfig {
  return {
    workingDirectory: "/tmp/workspace",
    instanceDir: "/tmp/instance",
    instanceName: "alpha",
    mcpServers: {},
    ...over,
  };
}

describe("MuseBackend busy pattern", () => {
  const { backend } = makeBackend();

  it("separates a working pane from a finished one", () => {
    const ready = backend.getReadyPattern();
    const busy = backend.getBusyPattern();

    // The ready marker alone cannot do it: the input box never leaves.
    expect(ready.test(WORKING)).toBe(true);
    expect(ready.test(IDLE)).toBe(true);

    expect(busy.test(WORKING)).toBe(true);
    expect(busy.test(IDLE)).toBe(false);
  });

  it("matches every phase word and glyph the TUI cycles through", () => {
    const busy = backend.getBusyPattern();
    for (const line of [
      "◇ Thinking (2s · esc to interrupt)",
      "◇ Working (4s · esc to interrupt)",
      "◇ Double checking (6s · esc to interrupt)",
      "◈ Double checking (8s · esc to interrupt)",
      "◆ Double checking (10s · esc to interrupt)",
      "◇ Thinking (1.5s · esc to interrupt)",
    ]) {
      expect(busy.test(line), line).toBe(true);
    }
  });

  it("rejects finished work, including the lines that carry a timer", () => {
    // A false positive on a STABLE pane pins the instance in `working` forever:
    // no auto-pause, the cancel button never retires, and eventually a hang
    // alert about an instance that is simply done.
    const busy = backend.getBusyPattern();
    for (const line of [
      "◆ Panes split the dark screen",                                  // an answer, same glyph
      "◆ Ran command · Write probe file to tmp · ✓ · 1.1s · ctrl+o",    // finished tool, has a timer
      "◆ succeeded",
      "… 20 more lines (use /export to save the full text)",
      "  muse-spark-1.3-contributor · high · /t/c/scratchpad · Launch overrides",
      "❯",
      "I pressed esc to interrupt it earlier",                           // prose naming the hint
    ]) {
      expect(busy.test(line), line).toBe(false);
    }
  });
});

describe("muse stuck detection with the busy veto", () => {
  const { backend } = makeBackend();
  const STUCK_MS = 15_000;

  it("reaches stuck on a frozen working pane", () => {
    const machine = new PaneStateMachine(
      backend.getReadyPattern(), STUCK_MS, 0, backend.getBusyPattern(),
    );
    expect(machine.observe(WORKING, 1).state).toBe("working");
    expect(machine.observe(WORKING, STUCK_MS + 1).state).toBe("stuck");
  });

  it("would have called that same frozen pane idle without it", () => {
    const machine = new PaneStateMachine(backend.getReadyPattern(), STUCK_MS, 0);
    expect(machine.observe(WORKING, 1).state).toBe("idle");
    expect(machine.observe(WORKING, STUCK_MS + 1).state).toBe("idle");
  });

  it("still settles to idle once the run ends", () => {
    const machine = new PaneStateMachine(
      backend.getReadyPattern(), STUCK_MS, 0, backend.getBusyPattern(),
    );
    machine.observe(WORKING, 1);
    expect(machine.observe(IDLE, 2).state).toBe("working"); // motion
    expect(machine.observe(IDLE, 3).state).toBe("idle");
  });
});

/** After an Escape-cancel, muse shows this (partial answer kept, idle prompt). */
const INTERRUPTED = [
  "  Muse Code 1.3.0",
  "❯ Write a haiku about tmux. Nothing else.",
  "◆ Panes split the",
  "────────────────────────────────────────────",
  "❯",
  "────────────────────────────────────────────",
  "  muse-spark-1.3-contributor · high · /t/c/scratchpad/muse-probe · Launch overrides",
].join("\n");

describe("MuseBackend isPeriodicRedrawIdlePane — structural idle proof (#932)", () => {
  const { backend } = makeBackend();

  it("returns true for an idle pane (status bar periodically redraws)", () => {
    // Mutation guard: removing isPeriodicRedrawIdlePane or returning false would
    // leave the daemon without `canProvePeriodicIdle`, causing every status-bar
    // repaint to call recordOutput() and pin the instance in `working` forever.
    expect(backend.isPeriodicRedrawIdlePane(IDLE)).toBe(true);
  });

  it("returns true for an interrupted pane (partial answer + idle prompt)", () => {
    // After Escape-cancel the prompt is idle; this must not stay stuck as working.
    expect(backend.isPeriodicRedrawIdlePane(INTERRUPTED)).toBe(true);
  });

  it("returns false for a working pane (busy indicator above the prompt)", () => {
    // The CliBackend contract: false positives can admit a delivery into a
    // busy CLI. The working indicator `◇ Thinking (2s · esc to interrupt)`
    // sits in the rows just above the top separator; the busy-pattern check
    // inside isPeriodicRedrawIdlePane returns false for working panes.
    expect(backend.isPeriodicRedrawIdlePane(WORKING)).toBe(false);
    // Confirm the outer PaneStateMachine also keeps it working (defence-in-depth):
    const machine = new PaneStateMachine(
      backend.getReadyPattern(), 15_000, 0, backend.getBusyPattern(),
    );
    // With settled: true (what the daemon passes after two positive probes):
    expect(machine.observe(WORKING, 1, { settled: true }).state).toBe("working");
  });

  it("returns false for screens without the ❯ + separator chrome", () => {
    // Startup / trust screen — no idle chrome yet.
    expect(backend.isPeriodicRedrawIdlePane(TRUST)).toBe(false);
    // Empty string: nothing to match.
    expect(backend.isPeriodicRedrawIdlePane("")).toBe(false);
    // A ❯ line with user text in the transcript (not the live prompt).
    const transcriptOnly = [
      "  Muse Code 1.3.0",
      "❯ Write a haiku about tmux. Nothing else.",
      "◆ Answer text here",
    ].join("\n");
    expect(backend.isPeriodicRedrawIdlePane(transcriptOnly)).toBe(false);
  });

  // B3 mutation-catching: three code paths that must independently gate.
  it("returns false when the ❯ + separator pair has no separator (separator-check mutation)", () => {
    // Without the `if (!/^─{10,}/.test(...)) return false` guard, a pane with
    // an empty ❯ not followed by a separator would incorrectly return true.
    const noSepAfterPrompt = [
      "  Muse Code 1.3.0",
      "◆ Some answer",
      "────────────────────────────────────────────",
      "❯",
      "  muse-spark-1.3-contributor · high · /tmp", // status bar, not separator
    ].join("\n");
    expect(backend.isPeriodicRedrawIdlePane(noSepAfterPrompt)).toBe(false);
  });

  it("returns false when the empty ❯ + separator pair is outside the bottom 8 rows (whole-pane-search mutation)", () => {
    // Without the `rows.length - 8` limit, searching the whole pane could find
    // an empty ❯ + separator pair in the conversation history (above the visible
    // idle chrome) and wrongly claim the pane is idle.
    const rows = [
      "❯",                             // empty ❯ in history, row 0
      "────────────────────────────────────────────", // separator, row 1
      "  follow-up content",            // row 2
      "  more content",                 // row 3
      "  more content",                 // row 4
      "  more content",                 // row 5
      "  more content",                 // row 6
      "  more content",                 // row 7
      "  more content",                 // row 8 — 9 rows from the end, outside bottom-8
      "  conversation line a",          // row 9 (bottom 8 starts here)
      "  conversation line b",
      "  conversation line c",
      "  conversation line d",
      "  conversation line e",
      "  conversation line f",
      "  conversation line g",
      "  conversation line h",          // row 16 (last)
    ];
    // bottom 8 = rows 9-16: no empty ❯ + separator → must return false.
    expect(backend.isPeriodicRedrawIdlePane(rows.join("\n"))).toBe(false);
  });

  it("returns false when the ❯ line carries draft text (draft-text mutation)", () => {
    // Without the `\s*$` anchor in `/^❯\s*$/`, a typed-but-unsent draft followed
    // by a separator would be accepted as the idle prompt — a delivery into a
    // pane still holding unsubmitted text.
    const draftInPrompt = [
      "────────────────────────────────────────────",
      "❯ unsent draft text",            // ❯ with content, not the idle prompt
      "────────────────────────────────────────────",
      "  muse-spark-1.3-contributor · high · /tmp",
    ].join("\n");
    expect(backend.isPeriodicRedrawIdlePane(draftInPrompt)).toBe(false);
  });
});

/**
 * The bottom of a live, idle muse 1.4.0 pane (120x36), captured 2026-09-28 while
 * the #958 instance sat parked at its prompt. The transcript did not fill the
 * window, so tmux padded the capture with blank rows below the status bar —
 * the shape every freshly restarted muse has.
 */
const SEP_120 = "─".repeat(120);
const LIVE_1_4_IDLE_TAIL = [
  "◆ .",
  "",
  "◆ Worked for 4m 20s · 2:03 PM",
  "",
  SEP_120,
  "❯",
  SEP_120,
  "  muse-spark-1.3-contributor · high · ~/Projects/AgEnD-agend-dev-muse · Launch overrides",
];
const LIVE_1_4_IDLE = [...LIVE_1_4_IDLE_TAIL, "", "", "", "", "", ""].join("\n");

describe("MuseBackend idle proof anchored to the live input box (#958)", () => {
  const { backend } = makeBackend();

  it("proves idle on the live 1.4.0 pane despite the blank rows under the status bar", () => {
    // The fixed bottom-8-rows window counted the padding: the prompt sat 9 rows
    // from the end and a genuinely idle muse stayed `working` forever. Dropping
    // the trailing-blank trim turns this red.
    expect(backend.isPeriodicRedrawIdlePane(LIVE_1_4_IDLE)).toBe(true);
    // Padding depth depends on how empty the window is; none of it may matter.
    for (const blanks of [0, 1, 12, 30]) {
      const pane = [...LIVE_1_4_IDLE_TAIL, ...Array(blanks).fill("   ")].join("\n");
      expect(backend.isPeriodicRedrawIdlePane(pane), `${blanks} padding rows`).toBe(true);
    }
  });

  it("proves idle on a freshly restarted pane, where the padding is deepest", () => {
    // Right after restart only the header is drawn, so almost the whole 36-row
    // window is blank below the status bar. This is the state #958 kept
    // reporting as `working` ("restart recovers it for one round").
    const fresh = [
      "",
      "  Muse Code 1.4.0",
      "",
      SEP_120,
      "❯",
      SEP_120,
      "  muse-spark-1.3-contributor · high · ~/Projects/AgEnD-agend-dev-muse · Launch overrides",
      ...Array(29).fill(""),
    ].join("\n");
    expect(backend.isPeriodicRedrawIdlePane(fresh)).toBe(true);
  });

  it("still sees a working pane as busy when it carries the same padding", () => {
    const working = [
      "❯ Write a haiku about tmux. Nothing else.",
      "◇ Thinking (2s · esc to interrupt)",
      SEP_120,
      "❯",
      SEP_120,
      "  muse-spark-1.3-contributor · high · ~/Projects/AgEnD-agend-dev-muse · Launch overrides",
      "", "", "", "", "", "",
    ].join("\n");
    expect(backend.isPeriodicRedrawIdlePane(working)).toBe(false);
  });

  it("ignores a complete input box that is only scrollback", () => {
    // An old idle frame above newer output (e.g. the pane before a turn was
    // submitted). The live screen must END with the input box; searching for
    // the shape anywhere would bless whatever muse is doing now.
    const pane = [
      SEP_120,
      "❯",
      SEP_120,
      "  muse-spark-1.3-contributor · high · ~/Projects/AgEnD-agend-dev-muse · Launch overrides",
      "❯ run the tests",
      "◇ Working (12s · esc to interrupt)",
      "  streaming tool output…",
      "", "", "",
    ].join("\n");
    expect(backend.isPeriodicRedrawIdlePane(pane)).toBe(false);
  });

  it("accepts a status bar that wraps onto a second row, but not a picker below it", () => {
    const wrapped = [
      "◆ Done.",
      SEP_120,
      "❯",
      SEP_120,
      "  muse-spark-1.3-contributor · high · ~/a/very/long/path/that/wraps/past/the/edge/of/the",
      "  /window · Launch overrides",
      "", "",
    ].join("\n");
    expect(backend.isPeriodicRedrawIdlePane(wrapped)).toBe(true);
    // Numbered options under the bar are a picker muse drew beneath the
    // input, not more of a wrapped bar. Unfamiliar means not idle.
    const extra = wrapped.replace("  /window · Launch overrides", "  /window · Launch overrides\n  1. an option\n  2. another");
    expect(backend.isPeriodicRedrawIdlePane(extra)).toBe(false);
  });

  it("accepts a status bar wrapped over three or four rows in a narrow pane, not five", () => {
    const status = [
      "  muse-spark-1.3-contributor · high · ~/Projects/some/deeply/nested",
      "  /workspace/for/a/very/long/project/name/that/keeps/going",
      "  /and/going · Launch",
      "  overrides",
    ];
    const pane = (rows: string[]) => ["◆ Done.", SEP_120, "❯", SEP_120, ...rows, "", ""].join("\n");
    expect(backend.isPeriodicRedrawIdlePane(pane(status.slice(0, 3))), "3 rows").toBe(true);
    expect(backend.isPeriodicRedrawIdlePane(pane(status)), "4 rows").toBe(true);
    // Past the cap the tail is no longer provably the bar: fail closed.
    expect(backend.isPeriodicRedrawIdlePane(pane([...status, "  more"])), "5 rows").toBe(false);
  });

  it("refuses an approval chooser drawn around a visible input box", () => {
    const tail = ["◆ Running a command", SEP_120, "❯", SEP_120];
    // A chooser where the status bar would be: not the bar's grammar.
    const chooserUnderBox = [...tail, "  1 Allow", "  2 Deny"].join("\n");
    expect(backend.isPeriodicRedrawIdlePane(chooserUnderBox)).toBe(false);
    // The bar, then a chooser: a picker under the box, not a wrapped bar.
    const barThenChooser = [...tail, LIVE_1_4_IDLE_TAIL.at(-1)!, "  1 Allow", "  2 Deny"].join("\n");
    expect(backend.isPeriodicRedrawIdlePane(barThenChooser)).toBe(false);
    const barThenPicker = [...tail, LIVE_1_4_IDLE_TAIL.at(-1)!, "  1. gpt-5", "  2. muse-spark"].join("\n");
    expect(backend.isPeriodicRedrawIdlePane(barThenPicker)).toBe(false);
    // The approval dialog above an otherwise idle-looking composer and bar. It
    // carries no elapsed-time marker, so the busy veto alone would miss it.
    const approvalAboveBox = [
      "Allow this command?",
      "  rm -rf build/",
      "> 1  Allow",
      "  2  Deny",
      "Use Up/Down or 1/2, then Enter. Esc quits.",
      SEP_120, "❯", SEP_120, LIVE_1_4_IDLE_TAIL.at(-1)!,
    ].join("\n");
    expect(backend.isPeriodicRedrawIdlePane(approvalAboveBox)).toBe(false);
    // A status row with a single field is not the bar either.
    expect(backend.isPeriodicRedrawIdlePane([...tail, "  Allow"].join("\n"))).toBe(false);
  });

  /**
   * Muse 1.4.0's list component, captured live on its login menu (2026-09-28,
   * isolated HOME, no credentials): the selected row carries `· Enter to
   * choose` and a hint row reads `↓↑ to select · Esc to quit`. `/model` needs a
   * logged-in session, so its option rows below are the ids listModels()
   * documents from the live picker, drawn in that captured component shape.
   * AgEnD never opens this picker itself (model changes restart); it appears
   * only when a human types `/model` in the pane.
   */
  const LIVE_1_4_LOGIN_PICKER = [
    "  Muse Code 1.4.0",
    "  Log in with browser · Enter to choose",
    "  Set an API key",
    "  ↓↑ to select · Esc to quit",
  ].join("\n");
  const modelPicker = [
    "  muse-spark-1.3-contributor (shares content) · Enter to choose",
    "  muse-spark-1.3",
    "  muse-spark-1.2",
    "  ↓↑ to select · Esc to cancel",
  ];

  it("refuses muse's picker component around an otherwise idle input box", () => {
    const bar = LIVE_1_4_IDLE_TAIL.at(-1)!;
    const box = [SEP_120, "❯", SEP_120, bar];
    expect(backend.isPeriodicRedrawIdlePane(LIVE_1_4_LOGIN_PICKER), "live login picker").toBe(false);
    expect(backend.isPeriodicRedrawIdlePane([...modelPicker, ...box].join("\n")), "picker above the box").toBe(false);
    expect(backend.isPeriodicRedrawIdlePane([...box, ...modelPicker.slice(0, 3)].join("\n")), "picker under the bar").toBe(false);
    // Either half of the chrome is enough; a redraw can catch one without the other.
    expect(backend.isPeriodicRedrawIdlePane([modelPicker[0], ...box].join("\n")), "selected row only").toBe(false);
    // The verbatim live hint (`Esc to quit`), so only the `↓↑ to select` half matches.
    expect(backend.isPeriodicRedrawIdlePane(["  ↓↑ to select · Esc to quit", ...box].join("\n")), "hint row only").toBe(false);
    // A `›` selection cursor, whatever the options are.
    const cursorAbove = ["Select effort", "› high", "  medium", "  low", ...box].join("\n");
    expect(backend.isPeriodicRedrawIdlePane(cursorAbove), "› cursor above the box").toBe(false);
    const cursorUnderBar = [...box, "  › muse-spark-1.3", "    muse-spark-1.2"].join("\n");
    expect(backend.isPeriodicRedrawIdlePane(cursorUnderBar), "› cursor under the bar").toBe(false);
  });

  it("does not mistake an answer that names model ids, or a submitted message, for the picker", () => {
    // Answer text may name models, even on consecutive bare rows; `❯ …` above
    // the box is muse's echo of a submitted message. None of it is picker
    // chrome, and treating it as such would re-create the #958 stall.
    const box = [SEP_120, "❯", SEP_120, LIVE_1_4_IDLE_TAIL.at(-1)!, "", ""];
    const separated = [
      "❯ which models can you run?",
      "◆ The default is",
      "  muse-spark-1.3-contributor",
      "  and the older one is",
      "  muse-spark-1.2",
      ...box,
    ].join("\n");
    expect(backend.isPeriodicRedrawIdlePane(separated), "ids separated by prose").toBe(true);
    const listed = ["◆ Available:", "  muse-spark-1.3", "  muse-spark-1.3-contributor (shares content)", "  muse-spark-1.2", ...box].join("\n");
    expect(backend.isPeriodicRedrawIdlePane(listed), "consecutive bare ids").toBe(true);
  });

  it("still proves idle when the last answer above the box is a numbered list", () => {
    // The dialog veto must not re-create the stall: numbered lists are
    // ordinary answer text.
    const pane = [
      "◆ Three options:",
      "  1. Allow the retry",
      "  2. Approve later",
      "  3. Trust the cache",
      "",
      SEP_120, "❯", SEP_120, LIVE_1_4_IDLE_TAIL.at(-1)!,
      "", "", "",
    ].join("\n");
    expect(backend.isPeriodicRedrawIdlePane(pane)).toBe(true);
  });

  it("does not take a draft, a missing top separator, or an unindented row for the status bar", () => {
    const withDraft = LIVE_1_4_IDLE.replace(/^❯$/m, "❯ unsent draft");
    expect(backend.isPeriodicRedrawIdlePane(withDraft)).toBe(false);
    const noTopSeparator = [
      "◆ .",
      "❯",
      SEP_120,
      "  muse-spark-1.3-contributor · high · ~/Projects/AgEnD-agend-dev-muse · Launch overrides",
    ].join("\n");
    expect(backend.isPeriodicRedrawIdlePane(noTopSeparator)).toBe(false);
    const unindentedTail = [...LIVE_1_4_IDLE_TAIL.slice(0, -1), "Press Ctrl-C again to quit"].join("\n");
    expect(backend.isPeriodicRedrawIdlePane(unindentedTail)).toBe(false);
  });
});

describe("MuseBackend launch command", () => {
  it("asks for both trust and approval, because either alone stalls", () => {
    // Verified live: `--disable-approval` on its own parks on the trust dialog.
    const { backend } = makeBackend();
    const cmd = backend.buildCommand(config());
    expect(cmd).toContain("--disable-approval");
    expect(cmd).toContain("--trust-workspace");
  });

  it("does not reach for --yolo", () => {
    // --yolo would also switch off the OS sandbox, which was measured to permit
    // everything an agent needs (workspace + tmp writes, proxied network).
    const { backend } = makeBackend();
    expect(backend.buildCommand(config())).not.toContain("--yolo");
  });

  it("drops the unattended flags when permissions are not skipped", () => {
    const { backend } = makeBackend();
    const cmd = backend.buildCommand(config({ skipPermissions: false }));
    expect(cmd).not.toContain("--disable-approval");
    expect(cmd).not.toContain("--trust-workspace");
  });

  it("pins the launcher's update check so it cannot repaint the pane mid-run", () => {
    const { backend } = makeBackend();
    expect(backend.buildCommand(config())).toMatch(/^XDG_CONFIG_HOME='[^']+' MUSE_UPDATE_INTERVAL_SECONDS=\d+ /);
  });

  it("passes the model and the reasoning effort through", () => {
    const { backend } = makeBackend();
    const cmd = backend.buildCommand(config({ model: "muse-spark-1.3", effort: "xhigh" }));
    // Both are shell-quoted: they end up in a command string, and a model name
    // is user-supplied config.
    expect(cmd).toContain("--model 'muse-spark-1.3'");
    expect(cmd).toContain("--reasoning-effort 'xhigh'");
  });

  it("adds the daemon-owned relay base URL only when one was prepared", () => {
    const { backend } = makeBackend();
    const cmd = backend.buildCommand(config({ museBaseUrl: "http://127.0.0.1:43127" }));
    expect(cmd).toContain("--base-url 'http://127.0.0.1:43127'");
    expect(backend.buildCommand(config())).not.toContain("--base-url");
  });

  it("resumes the session it stored, with resume last so root flags precede it", () => {
    const { backend, instanceDir } = makeBackend();
    writeFileSync(join(instanceDir, "session-id"), "01a0c787-ed6b-7050-90a6-ee040d396302\n");
    const cmd = backend.buildCommand(config({ model: "muse-spark-1.3" }));
    expect(cmd).toContain("resume 01a0c787-ed6b-7050-90a6-ee040d396302");
    // `muse [root options] resume <id>` is the form verified against the CLI.
    expect(cmd.indexOf("--model")).toBeLessThan(cmd.indexOf("resume "));
  });

  it("starts clean when the daemon says not to resume", () => {
    const { backend, instanceDir } = makeBackend();
    writeFileSync(join(instanceDir, "session-id"), "01a0c787-ed6b-7050-90a6-ee040d396302\n");
    expect(backend.buildCommand(config({ skipResume: true }))).not.toContain("resume");
  });

  it("refuses a stored session id that is not one", () => {
    // The id is interpolated into a shell command; anything else is dropped.
    const { backend, instanceDir } = makeBackend();
    writeFileSync(join(instanceDir, "session-id"), "$(rm -rf /)\n");
    expect(backend.buildCommand(config())).not.toContain("resume");
  });
});

describe("MuseBackend CLI env probe", () => {
  it("suppresses the launcher's update check while reading the CLI version", async () => {
    const { backend, instanceDir } = makeBackend();
    const binary = join(instanceDir, "muse-probe");
    writeFileSync(binary, "#!/bin/sh\nprintf 'Muse Code %s\\n' \"$MUSE_UPDATE_INTERVAL_SECONDS\"\n");
    chmodSync(binary, 0o755);
    (backend as any).binaryPath = binary;

    const env = await backend.probeCLIEnv();

    expect(env.version).toBe("Muse Code 31536000");
  });
});

describe("MuseBackend MCP instance isolation", () => {
  it("keeps two Muse instances on their own settings, wrappers, and sockets", () => {
    const root = mkdtempSync(join(process.cwd(), ".agend-muse-isolation-"));
    dirs.push(root);
    const previousXdg = process.env.XDG_CONFIG_HOME;
    process.env.XDG_CONFIG_HOME = join(root, "shared-xdg");
    try {
      const sharedMuseDir = join(process.env.XDG_CONFIG_HOME, "muse");
      mkdirSync(sharedMuseDir, { recursive: true });
      const sharedSettingsPath = join(sharedMuseDir, "settings.json");
      const sharedSettings = {
        schema_version: 1,
        model: "muse-spark-1.3",
        mcpServers: {
          "user-server": { type: "stdio", command: "user-mcp", args: [] },
          "agend-agend-old": { type: "stdio", command: "/old/agend-wrapper.sh", args: [] },
        },
      };
      writeFileSync(sharedSettingsPath, JSON.stringify(sharedSettings));
      const sharedAuthPath = join(sharedMuseDir, "auth.json");
      writeFileSync(sharedAuthPath, "test-only-credentials", { mode: 0o600 });
      writeFileSync(join(sharedMuseDir, "plugins.json"), "{}");
      mkdirSync(join(process.env.XDG_CONFIG_HOME, "git"));
      writeFileSync(join(process.env.XDG_CONFIG_HOME, "git", "config"), "[user]\n");

      const instances = ["dev-muse", "reviewer"] as const;
      const launches: Array<{ name: string; instanceDir: string; command: string }> = [];
      for (const name of instances) {
        const instanceDir = join(root, name);
        mkdirSync(instanceDir);
        const backend = new MuseBackend(instanceDir);
        const backendConfig = config({
          instanceDir,
          instanceName: name,
          workingDirectory: join(root, `${name}-worktree`),
          mcpServers: {
            agend: {
              command: "node",
              args: ["/agend/mcp-server.js"],
              env: { AGEND_SOCKET_PATH: join(instanceDir, "channel.sock") },
            },
          },
        });
        backend.writeConfig(backendConfig);
        launches.push({ name, instanceDir, command: backend.buildCommand(backendConfig) });
      }

      // Inspect both launch commands only after the second instance has written
      // its config. A shared settings path would now contain the last writer's
      // socket, even if the first instance's initial write looked correct.
      for (const { name, instanceDir, command } of launches) {
        const effectiveXdg = command.match(/XDG_CONFIG_HOME='([^']+)'/)?.[1] ?? process.env.XDG_CONFIG_HOME;
        const settingsPath = join(effectiveXdg, "muse", "settings.json");
        const isolatedSettings = JSON.parse(readFileSync(settingsPath, "utf8"));
        expect(isolatedSettings.model).toBe("muse-spark-1.3");
        expect(statSync(settingsPath).mode & 0o777).toBe(0o600);
        expect(Object.keys(isolatedSettings.mcpServers).sort()).toEqual(["user-server", `agend-agend-${name}`].sort());
        const wrapper = isolatedSettings.mcpServers[`agend-agend-${name}`].command as string;
        expect(wrapper).toBe(join(instanceDir, "mcp-wrapper-agend.sh"));
        expect(readFileSync(wrapper, "utf8")).toContain(`AGEND_SOCKET_PATH='${join(instanceDir, "channel.sock")}'`);
        expect(statSync(wrapper).mode & 0o777).toBe(0o700);
        expect(command).toContain(`XDG_CONFIG_HOME='${join(instanceDir, "muse-xdg")}'`);
        const authLink = join(effectiveXdg, "muse", "auth.json");
        expect(lstatSync(authLink).isSymbolicLink()).toBe(true);
        expect(readlinkSync(authLink)).toBe(sharedAuthPath);
        expect(readlinkSync(join(effectiveXdg, "muse", ".auth.json.lock"))).toBe(join(sharedMuseDir, ".auth.json.lock"));
        expect(readlinkSync(join(effectiveXdg, "muse", "plugins.json"))).toBe(join(sharedMuseDir, "plugins.json"));
        expect(readlinkSync(join(effectiveXdg, "git"))).toBe(join(process.env.XDG_CONFIG_HOME, "git"));
      }
      expect(JSON.parse(readFileSync(sharedSettingsPath, "utf8"))).toEqual(sharedSettings);
    } finally {
      if (previousXdg === undefined) delete process.env.XDG_CONFIG_HOME;
      else process.env.XDG_CONFIG_HOME = previousXdg;
    }
  });
});

describe("MuseBackend keys and commands", () => {
  const { backend } = makeBackend();

  it("cancels with Escape, never with Ctrl+C", () => {
    // Ctrl+C arms the quit confirmation; using it to cancel would leave every
    // instance one stray keypress from exiting.
    expect(backend.getCancelKey()).toBe("Escape");
    expect(backend.getCancelKey()).not.toBe("C-c");
  });

  it("quits through /quit, and needs Ctrl+C twice if it falls back to the key", () => {
    expect(backend.getQuitCommand()).toBe("/quit");
    expect(backend.getQuitKey()).toBe("C-c");
    expect(backend.getQuitKeyPresses()).toBe(2);
  });

  it("offers the slash commands muse actually has", () => {
    // Live: `/compact` prints "compacted" and the status bar then reads
    // "compacted context"; `/clear` empties the transcript.
    expect(backend.getCompactCommand()).toBe("/compact");
    expect(backend.getClearCommand()).toBe("/clear");
  });

  it("asks for a second Enter on every delivery", () => {
    // An Enter arriving in the same burst as the text is taken as a newline,
    // and the next one then submits the accumulated draft as one message. The
    // retry is safe because a bare Enter is a no-op both at an idle prompt and
    // mid-turn — both verified live.
    expect(backend.requiresDeliveryEnterRetry()).toBe(true);
  });

  it("takes a busy hand-off: input submitted mid-run is queued into that run's next step (M-4323)", () => {
    // Submitting mid-run goes into muse's queue ("◆ Queued input", "steering the running turn") and is taken at the
    // run's next model step — the semantics Claude Code's queue has at a tool boundary (#1169). Without it every
    // delivery waited for the end of a run that lasted up to half an hour. Proven on the box: readInputRow.
    expect(backendSupportsSteer("muse")).toBe(true);
    expect((backend as CliBackend).supportsQueuedInput?.()).toBe(true);
    expect(typeof (backend as CliBackend).readInputRow).toBe("function");
  });

  it("changes effort in place, with the levels muse actually took", () => {
    // Verified against a live session by sending the exact string AgEnD pastes
    // (`pasteRawToClassicInstance(name, "/effort " + level)`): low, xhigh, max
    // and high each moved the status bar. muse also accepts none/minimal/ultra,
    // which AgEnD has no canonical level for.
    expect(backend.getEffortStrategy()).toBe("runtime");
    expect(backend.getEffortLevels()).toEqual(["low", "medium", "high", "xhigh", "max"]);
  });

  it("switches model by restart, because the in-session command ignores its argument", () => {
    // `/model muse-spark-1.3` does not set the model — muse opens its picker and
    // drops the argument. A "runtime" strategy would paste a command that looks
    // accepted and changes nothing, so the restart path is the only honest one.
    expect(backend.getModelSwitchStrategy()).toBe("restart");
  });

  it("reports no context reading, because muse only shows it inside /status", () => {
    // The persistent status bar carries model, effort and path — no context —
    // so there is nothing a passive reader can see between turns. /ctx answers
    // only while a `/status` panel is still inside the 60 lines AgEnD captures,
    // and that limit is deliberate: injecting `/status` before every reading
    // would drop a panel into the user's transcript each time anyone asked.
    expect(backend.getContextUsage()).toBeNull();
  });

  it("lists the models the picker offers", async () => {
    const models = await backend.listModels();
    expect(models.map(m => m.id)).toContain("muse-spark-1.3");
    // #1796: the 1.4.7 picker follows catalog visibility — hidden
    // -contributor siblings are never listed.
    expect(models.map(m => m.id).filter(id => id.endsWith("-contributor"))).toEqual([]);
  });
});

describe("MuseBackend startup dialogs", () => {
  const { backend } = makeBackend();

  it("answers the trust screen that would otherwise hold the session forever", () => {
    const dialogs = backend.getStartupDialogs();
    const trust = dialogs.find(d => d.pattern.test(TRUST));
    expect(trust, "no dialog matches the captured trust screen").toBeDefined();
    // Option 1 is preselected and the footer says "Up/Down or 1/2, then Enter".
    expect(trust!.keys).toEqual(["1", "Enter"]);
  });

  it("waits out a login screen instead of typing at it", () => {
    const dialogs = backend.getStartupDialogs();
    const login = dialogs.find(d => d.pattern.test("Please run muse login to continue"));
    expect(login, "no dialog matches a login screen").toBeDefined();
    expect(login!.keys).toEqual([]);
  });

  it("leaves a ready pane alone", () => {
    for (const d of backend.getStartupDialogs()) {
      expect(d.pattern.test(IDLE), d.description).toBe(false);
    }
  });
});

describe("muse session lookup", () => {
  it("reads the workspace out of a route_facts record", () => {
    // Verbatim from a live session.jsonl, sequence 4.
    const head = '{"payload_type":"runtime.session.route_facts","payload":{"kind":"route_facts",'
      + '"record":{"cwd":"/home/han/projects/app","local_runtime_command_socket_path":"/x.sock"}}}';
    expect(museSessionCwd(head)).toBe("/home/han/projects/app");
  });

  it("unescapes a path rather than truncating it at the backslash", () => {
    expect(museSessionCwd('{"cwd":"/tmp/a\\"b/c"}')).toBe('/tmp/a"b/c');
  });

  it("returns null when the prefix has not reached route_facts", () => {
    expect(museSessionCwd('{"payload_type":"runtime.session.permission_format_declared"}')).toBeNull();
  });

  it("finds nothing before any session exists for the workspace", () => {
    const { backend } = makeBackend();
    backend.buildCommand(config({ workingDirectory: "/tmp/no-such-workspace-for-muse" }));
    expect(backend.getSessionId()).toBeNull();
  });
});

describe("muse is a backend the fleet can be pointed at", () => {
  it("is built by the factory", () => {
    expect(createBackend("muse", "/tmp/instance")).toBeInstanceOf(MuseBackend);
  });

  it("passes config validation, so fleet.yaml can say backend: muse", () => {
    expect(KNOWN_BACKENDS).toContain("muse");
  });
});
