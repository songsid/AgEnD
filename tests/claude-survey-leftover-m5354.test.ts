/**
 * M-5354 (Fable's review of #5813): a reply that quotes Claude's rating question, right above an empty input box, was
 * taken for the question and got AgEnD's 0. The 0 stayed in the box, and AgEnD writes no message onto text it can't prove
 * is its own. Now the question counts only under Claude's status row, and a 0 that lands in the box is taken back once.
 * The question's screens are tests/claude-survey-m5340.test.ts's.
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ClaudeCodeBackend, claudeSurveyActive } from "../src/backend/claude-code.js";
import { Daemon } from "../src/daemon.js";

const fixture = (name: string) => readFileSync(join(import.meta.dirname, "fixtures", `claude-2.1.35x-survey${name}-m5340.pane.txt`), "utf8");
const survey = fixture(""), busy = fixture("-busy");
const QUESTION = "● How is Claude doing this session? (optional)\n  1: Bad    2: Fine   3: Good   0: Dismiss\n";
const STATUS = "✻ Worked for 2m 39s · done 10:43 AM\n";
/** The question's two lines as an agent's reply, under the message it answers: no status row above them. */
const quoted = survey.replace(STATUS, "❯ what does the rating question look like?\n");
const withBox = (pane: string, text: string) => pane.replace(/^❯[\u00a0 ]?$/m, `❯\u00a0${text}`);
const answered = survey.replace(QUESTION, "");

const dirs: string[] = [];
const daemons: any[] = [];
const temp = () => { const dir = mkdtempSync(join(tmpdir(), "agend-survey-m5354-")); dirs.push(dir); return dir; };
afterEach(() => {
  for (const d of daemons.splice(0)) d.freezeRuntimeMonitors();
  vi.useRealTimers();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("the question counts only under Claude's status row", () => {
  it("matches under a finished turn, the live spinner, and a spinner with a tip row", () => {
    expect(quoted).toContain(QUESTION); expect(answered).not.toContain(QUESTION);
    expect(claudeSurveyActive(survey)).toBe(true);
    expect(claudeSurveyActive(busy)).toBe(true);
    expect(claudeSurveyActive(survey.replace(STATUS, "✽ Dillydallying…\n  ⎿  Tip: Use /btw to ask a side question\n"))).toBe(true);
    expect(claudeSurveyActive(survey.replace(STATUS, "✻ Waiting for 1 background agent to finish\n"))).toBe(true);
  });

  it("does not match a reply that quotes it, whatever stands above the reply", () => {
    for (const above of ["❯ what does the rating question look like?\n", "● Here it is.\n", "  ⎿  Read 2 files\n", "  a wrapped line\n", ""]) {
      expect(claudeSurveyActive(survey.replace(STATUS, above).replace("● The three files are updated and the checks pass.\n", "❯ show it\n")), JSON.stringify(above)).toBe(false);
    }
  });
});

/** A pane whose input box takes the typed keys; `real`: the question goes away on 0, as Claude's own does. */
function monitored(first: string, real: boolean, native = false) {
  vi.useFakeTimers(); vi.setSystemTime(new Date("2026-12-23T02:35:00Z"));
  const dir = temp(), logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const d = new Daemon("survey-m5354", {
    working_directory: dir, backend: "claude-code", log_level: "silent",
    restart_policy: { max_retries: 0, backoff: "linear", reset_after: 0 },
    context_guardian: { grace_period_ms: 600_000, max_age_hours: 0 },
    hang_detector: { enabled: false, timeout_minutes: 10, idle_debounce_ms: 10 },
  } as any, dir, false, new ClaudeCodeBackend(dir), undefined, { child: () => logger } as any) as any;
  daemons.push(d);
  /** `changes`: how often the screen changes between AgEnD's look and its Backspace (a native pane then refuses it). */
  const io = { base: answered, box: "", keys: [] as string[], refused: 0, changes: 0 };
  if (native) d.nativePaneLifecycle = true;
  const pane = async () => io.box ? withBox(io.base, io.box) : io.base;
  d.instanceState = "working";
  d.tmux = {
    capturePane: vi.fn(pane), capturePaneWithHistory: vi.fn(pane),
    isWindowAlive: vi.fn(async () => true), getWindowId: () => "@owned-stub",
    sendKeys: vi.fn(async (key: string) => { io.keys.push(key); if (real) io.base = answered; else io.box += key; return true; }),
    deleteBackward: vi.fn(async (count: number, _ms?: number, proof?: { kind: string; screen: string }) => {
      if (native && io.changes > 0) { io.changes--; io.base += "\n"; }
      if (native ? proof?.kind !== "dialog" || proof.screen !== await pane() : proof !== undefined) { io.refused++; return false; }
      io.keys.push(`BSpace×${count}`); io.box = io.box.slice(0, -count); return true; }),
    pasteText: vi.fn(async (text: string) => { io.keys.push(`paste:${text}`); return true; }),
    sendSpecialKey: vi.fn(async (key: string) => { io.keys.push(key); return true; }),
  };
  d.startErrorMonitor();
  setTimeout(() => { io.base = first; d.instanceStateLastOutputAt = Date.now(); }, 2_000);
  return io;
}

describe("the running daemon", () => {
  it("types nothing for a quoted question", async () => {
    const io = monitored(quoted, false);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(io.keys).toEqual([]);
  });

  it("takes back a 0 that landed in the box, once, and types no other", async () => {
    const io = monitored(survey, false);
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(io.keys).toEqual(["0", "BSpace×1"]);
    expect(io.box).toBe("");
  });

  it("on a native pane it takes the 0 back with the screen it saw; a screen that changed meanwhile gets no Backspace, the next look tries again (M-5357)", async () => {
    const io = monitored(survey, false, true); io.changes = 1;
    while (!io.refused) await vi.advanceTimersByTimeAsync(100);
    expect([io.keys, io.box]).toEqual([["0"], "0"]);
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect([io.keys, io.box, io.refused]).toEqual([["0", "BSpace×1"], "", 1]);
  });

  it("leaves alone a 0 typed after the real question was dismissed", async () => {
    const io = monitored(survey, true);
    await vi.advanceTimersByTimeAsync(12_000);
    expect(io.keys).toEqual(["0"]);
    io.box = "0";
    await vi.advanceTimersByTimeAsync(30_000);
    expect(io.keys).toEqual(["0"]);
  });

  it("leaves alone a longer text, and a 0 AgEnD did not type", async () => {
    const io = monitored(survey, false);
    while (!io.keys.length) await vi.advanceTimersByTimeAsync(100);
    io.box = "0 is what I would pick";
    await vi.advanceTimersByTimeAsync(30_000);
    expect(io.keys).toEqual(["0"]);
    const backend = new ClaudeCodeBackend(temp());
    expect(backend.getRuntimeDialogs().filter(dialog => (Daemon as any).dialogMatches(dialog, withBox(survey, "0")))).toEqual([]);
  });

  it("a new launch answers the question again", () => {
    const dir = temp(), backend = new ClaudeCodeBackend(dir) as any;
    backend.binaryPath = "/usr/bin/claude";
    const live = (pane: string) => backend.getRuntimeDialogs().filter((dialog: any) => (Daemon as any).dialogMatches(dialog, pane));
    live(survey)[0].onAnswered(); live(withBox(survey, "0"))[0].onAnswered();
    expect(live(survey)).toEqual([]);
    backend.buildCommand({ workingDirectory: dir, instanceDir: dir, instanceName: "w", mcpServers: {}, skipPermissions: true });
    expect(live(survey).map((dialog: any) => dialog.keys)).toEqual([["0"]]);
  });
});
