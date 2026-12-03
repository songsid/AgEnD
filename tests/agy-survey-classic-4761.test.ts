/**
 * #4761 (external report, AgEnD 2.4.0 + agy 1.5.22, a ClassicBot room instance): agy's feedback survey was recognised
 * ("Antigravity feedback survey — skip", reported as parked after 60 s) but the `0` was never sent.
 *   1. A ClassicBot room instance runs with `lightweight: true`, and a lightweight daemon never started the error monitor:
 *      the one poller that answers runtime dialogs. Only the delivery path's probe saw the survey, and it parks and reports,
 *      never answers. The monitor now runs for a lightweight instance too, for its runtime dialogs only: the error,
 *      interactive-prompt, foreground-process, sign-in and nudge detectors stay off for it, as before.
 *   2. The skip was pasted (bracketed paste). agy's Bubble Tea menus read a paste as pasted text, not as the key (in the
 *      1.5.22 rig the settings search dropped a pasted character and took the same one typed). It is now typed.
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AntigravityBackend } from "../src/backend/antigravity.js";
import { Daemon } from "../src/daemon.js";

const fixture = (name: string) => readFileSync(join(import.meta.dirname, "fixtures/agy-survey-3143", name), "utf8");
const emptyBox = "─".repeat(60) + "\n>\n" + "─".repeat(60) + "\nContext 22% used\n";
const survey = fixture("legacy-width-31.txt") + "Context 22% used\n";
const backend = () => new AntigravityBackend("/nonexistent-agy-4761", "/nonexistent-home", "/nonexistent-agend");

const dirs: string[] = [];
const daemons: any[] = [];
afterEach(() => {
  for (const d of daemons.splice(0)) d.freezeRuntimeMonitors();
  vi.useRealTimers();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function makeDaemon(extra: Record<string, unknown>) {
  vi.useFakeTimers(); vi.setSystemTime(new Date("2026-12-03T05:00:00Z"));
  const dir = mkdtempSync(join(tmpdir(), "agend-agy-4761-")); dirs.push(dir);
  const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const d = new Daemon("agy-classic-4761", {
    working_directory: dir, backend: "antigravity", log_level: "silent",
    restart_policy: { max_retries: 0, backoff: "linear", reset_after: 0 },
    context_guardian: { grace_period_ms: 600_000, max_age_hours: 0 },
    hang_detector: { enabled: false, timeout_minutes: 10, idle_debounce_ms: 10 },
    ...extra,
  } as any, dir, false, backend(), undefined, { child: () => logger } as any) as any;
  daemons.push(d);
  const io = { pane: "⣯  Generating...\n" + emptyBox, typed: [] as string[], pasted: [] as string[] };
  d.instanceState = "working";
  d.tmux = {
    capturePane: vi.fn(async () => io.pane), capturePaneWithHistory: vi.fn(async () => io.pane),
    isWindowAlive: vi.fn(async () => true), getWindowId: () => "@owned-stub",
    sendKeys: vi.fn(async (key: string) => { io.typed.push(key); io.pane = emptyBox; return true; }),
    pasteText: vi.fn(async (text: string) => { io.pasted.push(text); return true; }),
    sendSpecialKey: vi.fn(async () => true),
  };
  return { d, io, logger };
}

describe("1. a lightweight (ClassicBot room) instance answers its runtime dialogs", () => {
  it("the survey painted after a turn is skipped with a typed 0, as on a full instance", async () => {
    for (const lightweight of [true, false]) {
      const { d, io, logger } = makeDaemon({ lightweight });
      d.startErrorMonitor();
      setTimeout(() => { io.pane = survey; d.instanceStateLastOutputAt = Date.now(); }, 2_000);
      await vi.advanceTimersByTimeAsync(16_000);
      expect(io.typed, `lightweight=${lightweight}`).toEqual(["0"]);
      expect(io.pasted).toEqual([]);
      expect(d.tmux.sendSpecialKey).not.toHaveBeenCalled();
      expect(logger.info).toHaveBeenCalledWith(expect.anything(), "Auto-dismissing runtime dialog: Antigravity feedback survey — skip");
      d.freezeRuntimeMonitors(); vi.useRealTimers();
    }
  });

  it("the monitor is started (and resumed after a pause) for a lightweight instance", () => {
    const { d } = makeDaemon({ lightweight: true });
    const start = vi.spyOn(d, "startErrorMonitor");
    d.runtimeMonitorsFrozen = true;
    d.resumeRuntimeMonitors();
    expect(start).toHaveBeenCalledTimes(1);
    expect(d.errorMonitorTimer).not.toBeNull();
  });

  it("dialogs only: an error pattern or an unanswered prompt on a lightweight pane raises nothing new", async () => {
    const { d, io } = makeDaemon({ lightweight: true });
    const evaluate = vi.spyOn(d, "evaluateErrorPatterns");
    const prompt = vi.spyOn(d.interactivePromptDetector, "observe");
    const unrecognised = vi.spyOn(d, "trackUnrecognisedPrompt");
    const login = vi.spyOn(d, "reportLoginScreen");
    const emitted: string[] = [];
    const emit = d.emit.bind(d);
    d.emit = (event: string, ...args: unknown[]) => { emitted.push(event); return emit(event, ...args); };
    io.pane = "Error: quota exhausted, try again later\nDo you want to continue? [y/N]\n" + emptyBox;
    d.startErrorMonitor();
    await vi.advanceTimersByTimeAsync(31_000);
    expect(evaluate).not.toHaveBeenCalled();
    expect(prompt).not.toHaveBeenCalled();
    expect(unrecognised).not.toHaveBeenCalled();
    expect(login).not.toHaveBeenCalled();
    expect(emitted.filter(e => ["pty_error", "interactive_prompt", "dialog_parked"].includes(e))).toEqual([]);
    expect(io.typed).toEqual([]); expect(io.pasted).toEqual([]);
  });

  it("a full instance keeps every detector (control)", async () => {
    const { d, io } = makeDaemon({});
    const evaluate = vi.spyOn(d, "evaluateErrorPatterns");
    io.pane = "ok\n" + emptyBox;
    d.startErrorMonitor();
    await vi.advanceTimersByTimeAsync(11_000);
    expect(evaluate).toHaveBeenCalled();
  });
});
