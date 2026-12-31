import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pino from "pino";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CodexBackend } from "../src/backend/codex.js";
import { Daemon } from "../src/daemon.js";
import type { Logger } from "../src/logger.js";
import { SupersededStartError } from "../src/instance-lifecycle.js";
import type { WindowState } from "../src/pane-port.js";
import { resetTmuxResolution } from "../src/tmux-binary.js";
import { TmuxManager } from "../src/tmux-manager.js";

/** M-5999: a CLI that ends at once is noticed at once, and its last words are still there. */
const SYSTEM_TMUX = (() => { try { return execFileSync("sh", ["-c", "command -v tmux"], { encoding: "utf8" }).trim(); } catch { return ""; } })();
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

describe.skipIf(!SYSTEM_TMUX)("a real window whose program exits at once", () => {
  const before = { bin: process.env.AGEND_TMUX_BIN, dir: process.env.TMUX_TMPDIR };
  let sock: string, root: string;
  const tmux = (...args: string[]) => execFileSync(SYSTEM_TMUX, ["-L", sock, "-f", "/dev/null", ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  beforeEach(() => {
    sock = `agend-test-m5999-${randomUUID().slice(0, 8)}`;
    root = realpathSync(mkdtempSync("/tmp/m5999-"));   // short: a Unix socket's path has a limit
    process.env.TMUX_TMPDIR = root; process.env.AGEND_TMUX_BIN = SYSTEM_TMUX; resetTmuxResolution();
    TmuxManager.setSocketName(sock);
    tmux("new-session", "-d", "-s", "s", "-n", "keep", "sleep 60");
  });
  afterEach(() => {
    try { tmux("kill-server"); } catch { /* gone */ }
    TmuxManager.setSocketName(null);
    for (const [k, v] of [["TMUX_TMPDIR", before.dir], ["AGEND_TMUX_BIN", before.bin]] as const) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    resetTmuxResolution(); rmSync(root, { recursive: true, force: true });
  });
  const ended = async (m: TmuxManager) => { for (let i = 0; i < 40; i++) { const s = await m.windowState(); if (s !== "alive") return s; await sleep(50); } return "alive"; };

  it("keeps its window and last output, every time", async () => {
    for (let i = 0; i < 8; i++) {
      const m = new TmuxManager("s", "");
      await m.createWindow("echo LAST WORDS; exit 7", "/tmp", `w${i}`);
      expect(await ended(m), `try ${i}`).toBe("dead");
      await sleep(200);
      const status = await m.getPaneStatus();
      expect(status?.alive).toBe(false);
      expect([7, undefined], "tmux 3.4 can miss the code of so short a program for good, but it never names another").toContain(status?.exitCode);
      expect(await m.capturePaneWithHistory(50)).toContain("LAST WORDS");
    }
  });

  it("only the new window is kept: another one in the session still closes with its program", async () => {
    await new TmuxManager("s", "").createWindow("exit 7", "/tmp", "mine");
    expect(tmux("show-options", "-w", "-v", "-t", "s:keep", "remain-on-exit").trim()).toBe("");
  });

  it("M-6000: a stand-in CLI that shows its prompt and ends a second later: the start that gives it the handover fails", async () => {
    const m = new TmuxManager("s", ""), dir = join(root, "i"); mkdirSync(dir);
    await m.createWindow("printf '\\342\\200\\272 Ask Codex to do anything\\n  Context 100%% left\\n'; sleep 1; exit 1", "/tmp", "cli");
    const d = new Daemon("m6000", { working_directory: dir, backend: "codex", restart_policy: { max_retries: 0, backoff: "linear", reset_after: 0 }, context_guardian: { grace_period_ms: 600_000, max_age_hours: 0 }, log_level: "silent" } as never,
      dir, false, new CodexBackend(dir) as never, undefined, pino({ level: "silent" }) as Logger) as unknown as Record<string, any>;
    d.tmux = m; d.killProcessTree = async () => {};
    const note = { text: "[system:handover]\nYou now run on Codex instead of Claude Code.", taken: 0, accept() { note.taken++; } };
    d.setSwitchHandover(note);
    await expect(d.giveHandoverAtStart(false)).rejects.toThrow("CLI failed to start: it ended right after it started");
    expect(note.taken).toBe(0); expect(await m.windowState()).toBe("gone");
  }, 20_000);

  it("alive, gone and unknown are three answers", async () => {
    const m = new TmuxManager("s", "");
    await m.createWindow("sleep 60", "/tmp", "w");
    expect(await m.windowState()).toBe("alive");
    tmux("kill-window", "-t", `s:${m.getWindowId()}`);
    expect(await m.windowState()).toBe("gone");
    // A tmux that gives no usable answer proves nothing, whatever became of the window.
    vi.spyOn(TmuxManager, "listWindowsStrict").mockRejectedValue(new Error("timed out"));
    expect(await m.windowState()).toBe("unknown");
    vi.restoreAllMocks();
  });
});

/** M-6000: a CLI that passes the start check and is over before it took the handover from a change. `/backend` called that "now runs". */
describe("a CLI that ends while it is given the handover", () => {
  let dir: string;
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "m6000-")); });
  afterEach(() => { vi.restoreAllMocks(); rmSync(dir, { recursive: true, force: true }); });
  const PROMPT = "› Ask Codex to do anything\n  Context 100% left";
  function given(state: () => WindowState, takes = false) {
    const d = new Daemon("m6000", { working_directory: dir, backend: "codex", restart_policy: { max_retries: 0, backoff: "linear", reset_after: 0 }, context_guardian: { grace_period_ms: 600_000, max_age_hours: 0 }, log_level: "silent" } as never,
      dir, false, new CodexBackend(dir) as never, undefined, pino({ level: "silent" }) as Logger) as unknown as Record<string, any>;
    const note = { text: "[system:handover]\nYou now run on Codex instead of Claude Code.", taken: 0, accept() { note.taken++; } };
    let pane = PROMPT;
    d.tmux = { getWindowId: () => "@1", windowState: async () => state(), getPaneStatus: async () => null, capturePane: async () => pane, capturePaneWithHistory: async () => pane, killWindow: vi.fn(async () => {}),
      pasteBuffer: vi.fn(async (text: string) => { if (takes) pane = `› ${text}\n• Working (1s)\n${PROMPT}`; return takes; }), sendSpecialKey: async () => true, getLastSendSpecialKeyError: () => null };
    d.killProcessTree = vi.fn(async () => {});
    d.setSwitchHandover(note);
    return { d, note };
  }
  it.each(["dead", "gone"] as const)("%s: the start fails, and its window is cleared away", async state => {
    const { d, note } = given(() => state);
    await expect(d.giveHandoverAtStart(false)).rejects.toThrow("CLI failed to start: it ended right after it started");
    expect([note.taken, d.tmux.killWindow.mock.calls.length]).toEqual([0, 1]);
  }, 15_000);
  it.each([["it still runs", "alive"], ["tmux gives no answer", "unknown"]] as const)("not taken, but %s: the start stands, and the handover stays due", async (_what, state) => {
    const { d, note } = given(() => state);
    await d.giveHandoverAtStart(false);
    expect([note.taken, d.handoverMissed, d.tmux.killWindow.mock.calls.length]).toEqual([0, true, 0]);
  }, 15_000);
  it.each([["seen dead, then no answer", ["dead", "unknown"]], ["seen gone, then no answer", ["gone", "unknown"]], ["alive, then seen dead", ["alive", "dead"]]] as Array<[string, WindowState[]]>)("%s: over is over, the start fails", async (_what, looks) => {
    let asked = 0;
    const { d, note } = given(() => looks[Math.min(asked++, looks.length - 1)]!);
    await expect(d.giveHandoverAtStart(false)).rejects.toThrow("CLI failed to start: it ended right after it started");
    expect([note.taken, d.tmux.killWindow.mock.calls.length]).toEqual([0, 1]);
  }, 15_000);
  it("seen dead, and a stop comes before the start is judged: a cancelled launch", async () => {
    const { d } = given(() => "dead"), give = d.giveSwitchHandover.bind(d);
    d.giveSwitchHandover = async () => { const over = await give(); d.launchFenceEpoch++; return over; };
    await expect(d.giveHandoverAtStart(false)).rejects.toThrow("Launch cancelled");
    expect(d.tmux.killWindow).not.toHaveBeenCalled();
  }, 15_000);
  it("over only after it took the handover: it did run", async () => {
    const { d, note } = given(() => "dead", true);
    await d.giveHandoverAtStart(false);
    expect([note.taken, d.tmux.killWindow.mock.calls.length]).toEqual([1, 0]);
  }, 15_000);
  it("a stop closed the window meanwhile: a cancelled launch, not a failed one", async () => {
    const { d } = given(() => { d.launchFenceEpoch++; return "gone"; });
    await expect(d.giveHandoverAtStart(false)).rejects.toThrow("Launch cancelled");
    expect(d.tmux.killWindow).not.toHaveBeenCalled();
  }, 15_000);
});

describe("a start whose CLI is over", () => {
  let dir: string;
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "m5999-d-")); });
  afterEach(() => { vi.restoreAllMocks(); rmSync(dir, { recursive: true, force: true }); });
  /** The Daemon as its own parts see it: the stand-ins below take the place of private ones. */
  type AnyDaemon = Record<string, any>;

  /** The real start flow after the launch: tmux and the output watcher are stand-ins, and the watcher never sees anything. */
  function starting(state: () => WindowState | Promise<WindowState>, seesOutput = false): AnyDaemon {
    const d = new Daemon("m5999", { working_directory: dir, backend: "claude-code", restart_policy: { max_retries: 0, backoff: "linear", reset_after: 0 }, context_guardian: { grace_period_ms: 600_000, max_age_hours: 0 }, log_level: "silent" } as any,
      dir, true, undefined, undefined, pino({ level: "silent" }) as Logger) as unknown as AnyDaemon;
    const never = (ms: number, v: boolean) => new Promise<boolean>(r => { setTimeout(() => r(v), ms).unref(); });
    d.tmux = { getWindowId: () => "@1", createWindow: vi.fn(async () => "@1"), setRemainOnExit: vi.fn(async () => {}), pipeOutput: vi.fn(async () => {}), windowState: vi.fn(async () => state()),
      getPaneStatus: vi.fn(async () => null), capturePane: vi.fn(async () => { throw new Error("no window"); }), killWindow: vi.fn(async () => {}) };
    d.controlClient = { registerWindow: vi.fn(async () => {}), unregisterWindow: vi.fn(), waitForOutput: vi.fn((_w: string, ms: number) => seesOutput ? Promise.resolve(true) : never(ms, false)), waitForIdle: vi.fn((_w: string, ms: number) => never(ms, true)) };
    vi.spyOn(TmuxManager, "ensureSession").mockResolvedValue(undefined);
    d.bindInstanceStateOutputListener = vi.fn();
    d.backend = { binaryName: "claude", writeConfig: vi.fn(), buildCommand: vi.fn(() => "claude"), getReadyPattern: () => /❯/ };
    return d;
  }
  const timed = async <T,>(run: Promise<T>) => { const t = performance.now(); const result = await run.then(v => ({ v, e: undefined as Error | undefined }), (e: Error) => ({ v: undefined, e })); return { ...result, ms: performance.now() - t }; };

  it.each(["dead", "gone"] as const)("%s, and its output was never seen: the start fails within seconds, not at the end of the wait", async (state) => {
    const d = starting(() => state);
    const { v, ms } = await timed(d["trySpawnInsideGate"](false, 60_000));
    expect(v).toBe(false);
    expect(ms).toBeLessThan(5_000);
  });

  it("over while the screen settles: noticed there too", async () => {
    const d = starting(() => "dead", true);
    const { v, ms } = await timed(d["trySpawnInsideGate"](false, 60_000));
    expect(v).toBe(false);
    expect(ms).toBeLessThan(5_000);
  });

  it("no answer from tmux never ends the wait", async () => {
    const d = starting(() => "unknown");
    let over = false;
    void d["trySpawnInsideGate"](false, 60_000).then(() => { over = true; }, () => { over = true; });
    await sleep(2_500);
    expect(over).toBe(false);
    expect(d.tmux.windowState.mock.calls.length).toBeGreaterThan(1);
  });

  it("a stop that closed the window cancels the start: it is not counted as a failed one", async () => {
    const d = starting(() => { d["launchFenceEpoch"]++; return "gone"; });
    const { v, e } = await timed(d["trySpawnInsideGate"](false, 60_000));
    expect(v).toBeUndefined();
    expect(String(e)).toMatch(/Launch cancelled/);
  });

  it("the scan for questions ends as well when the window is gone, instead of taking the agent for ready", async () => {
    const d = starting(() => "gone");
    const { v, ms } = await timed(d["dismissDialogsUntilReady"](30_000));
    expect(v).toBe(false);
    expect(ms).toBeLessThan(3_000);
  });

  /** Alive when the scan begins and over from the nth question on, while its last screen can still be read. */
  function dying(screen: string, aliveFor: number, end: WindowState = "dead"): AnyDaemon {
    let asked = 0;
    const d = starting(() => ++asked > aliveFor ? end : "alive");
    d.tmux.capturePane = vi.fn(async () => screen);
    d.tmux.sendSpecialKey = vi.fn(async () => true); d.tmux.sendKeys = vi.fn(async () => true);
    return d;
  }

  it.each([
    ["an old prompt", "❯ "],
    ["its last words", "Error: something went wrong\nPane is dead (status 1)"],
    ["nothing", ""],
  ])("a CLI that ends after the first check, with %s still readable: failed within seconds, never ready", async (_n, screen) => {
    for (const aliveFor of [1, 2]) {
      const d = dying(screen, aliveFor), { v, ms } = await timed(d["finishStartupScan"](30_000));
      expect(v, `alive for ${aliveFor}`).toBe(false);
      expect(ms).toBeLessThan(3_000);
    }
  });

  it("a question on the last screen of a CLI that is over gets no key", async () => {
    const d = dying("Trust the files here?\n❯ 1. Yes", 1);
    d.backend.getStartupDialogs = () => [{ pattern: /Trust the files/, keys: ["Enter"], description: "a question" }];
    expect((await timed(d["finishStartupScan"](30_000))).v).toBe(false);
    expect(d.tmux.sendSpecialKey).not.toHaveBeenCalled();
    expect(d.tmux.sendKeys).not.toHaveBeenCalled();
  });

  it("a CLI that lives is ready as before, and no answer about it changes nothing", async () => {
    for (const state of ["alive", "unknown"] as const) expect((await timed(dying("❯ ", 1, state)["finishStartupScan"](30_000))).v).toBe(true);
  });

  it("stopped during the scan: a cancelled start, not a failed one", async () => {
    const d = dying("Error: bye", 3);
    const really = d.tmux.windowState;
    d.tmux.windowState = vi.fn(async () => { const s = await really(); if (s === "dead") d["launchFenceEpoch"]++; return s; });
    d.controlClient.waitForOutput = vi.fn(async () => true); d.controlClient.waitForIdle = vi.fn(async () => true);
    const { v, e } = await timed(d["trySpawnInsideGate"](false, 60_000));
    expect(v === false, "never reported as a CLI that failed to start").toBe(false);
    if (e) expect(String(e)).toMatch(/Launch cancelled/);
  });

  describe("M-6003: a start that is no longer wanted", () => {
    /** Wanted for a second; then a stop has superseded it. */
    const superseded = (d: AnyDaemon) => { const t = performance.now(); d["startStillWanted"] = () => { if (performance.now() - t > 1_000) throw new SupersededStartError("m5999"); }; return d; };

    it("a CLI that prints nothing: the wait ends with the stop, not after the whole output time", async () => {
      const { v, e, ms } = await timed(superseded(starting(() => "alive"))["trySpawnInsideGate"](false, 60_000));
      expect(v).toBeUndefined();
      expect(e).toBeInstanceOf(SupersededStartError);
      expect(ms).toBeLessThan(3_000);
    });

    it("while the screen settles, and in the scan for questions, too", async () => {
      expect((await timed(superseded(starting(() => "alive", true))["trySpawnInsideGate"](false, 60_000))).e).toBeInstanceOf(SupersededStartError);
      const d = superseded(starting(() => "alive")); d.tmux.capturePane = vi.fn(async () => "Loading...");
      const { e, ms } = await timed(d["finishStartupScan"](30_000));
      expect(e).toBeInstanceOf(SupersededStartError);
      expect(ms).toBeLessThan(3_000);
    });

    it("it is asked for a start only: a later respawn or wake of the same agent has nothing to ask", async () => {
      const d = starting(() => "alive"), wanted = vi.fn();
      d["startAdmitted"] = vi.fn(async () => { expect(d["startStillWanted"]).toBe(wanted); });
      d["setStartStillWanted"](wanted); await d["start"]();
      expect(d["startStillWanted"]).toBeUndefined();
      d["startAdmitted"] = vi.fn(async () => { throw new Error("failed"); });
      d["setStartStillWanted"](wanted); await expect(d["start"]()).rejects.toThrow("failed");
      expect(d["startStillWanted"]).toBeUndefined();
    });
  });

  it("the log waits a moment for an exit code that tmux does not know yet", async () => {
    const d = starting(() => "dead"), warn = vi.fn();
    d.logger = { warn, debug: vi.fn(), info: vi.fn(), error: vi.fn() };
    d.tmux.getPaneStatus = vi.fn().mockResolvedValueOnce({ alive: false }).mockResolvedValue({ alive: false, exitCode: 7 });
    d.tmux.capturePaneWithHistory = vi.fn(async () => "LAST WORDS");
    await d["logFailedStart"]("fresh", 1);
    expect(warn.mock.calls[0]![0]).toMatchObject({ ended: true, exitCode: 7, lastOutput: "LAST WORDS" });
  });

  it("a window that is gone is logged as ended, with nothing more to show", async () => {
    const d = starting(() => "gone"), warn = vi.fn();
    d.logger = { warn, debug: vi.fn(), info: vi.fn(), error: vi.fn() };
    d.tmux.capturePaneWithHistory = vi.fn(async () => { throw new Error("no window"); });
    await d["logFailedStart"]("resume", 2);
    expect(warn.mock.calls[0]![0]).toMatchObject({ ended: true, exitCode: null, lastOutput: null });
  });

  it.each([["alive", false], ["unknown", false], ["dead", true], ["gone", true]] as const)("cliEnded with %s: %s", async (state, over) => {
    expect(await starting(() => state)["cliEnded"]()).toBe(over);
  });
});
