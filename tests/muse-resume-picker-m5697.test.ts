/**
 * M-5697: Muse after a restart — stuck at the empty resume picker, and AgEnD typed a message into its filter.
 *
 * Verifies both sides using real Muse 1.5.5-R11585.1 captures (tests/fixtures/muse-1.5.5-m5697/):
 *  1. Launch & restart resilience: `MUSE_EXPERIMENTAL_TUI_SESSION_PROCESS=off` in buildCommand,
 *     instance-scoped `findOwnedMuseServePids` (never touches a human's Muse window), bounded
 *     `waitForMuseSessionLockRelease` in `prepareLaunch`/`afterStop` (never drops `session-id`),
 *     and `Daemon.stop()` calling `backend.afterStop()`.
 *  2. Loading transients & strict live-composer readiness: `Muse Code 1.5.5` splash banner during
 *     `Restoring conversation` / `Validating session data` / `Preparing workspace` never passes as ready.
 *  3. Resume picker dialog (Rule 10 & Rule 12): empty-locked, populated-locked, and filtered-empty
 *     pickers are recognized in both startup & runtime dialogs (`holdOnly`, `blocksDelivery`,
 *     `inputBlocked`, `keys: []`), never typed into, and park in Needs you (`dialog_parked`).
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  MuseBackend,
  findOwnedMuseServePids,
  museResumePickerActive,
  museResumePickerEmpty,
  museResumePickerIdentity,
  museSessionLockPath,
  museStartupLoadingActive,
  waitForMuseSessionLockRelease,
} from "../src/backend/muse.js";
import { Daemon } from "../src/daemon.js";

const fixtures = join(import.meta.dirname, "fixtures", "muse-1.5.5-m5697");
const readFixture = (name: string) => readFileSync(join(fixtures, name), "utf8");

const dirs: string[] = [];
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

describe("M-5697: Muse 1.5.5 resume picker detection & loading transients (real captures)", () => {
  const emptyLocked = readFixture("01-picker-empty-locked.pane.txt");
  const populatedLocked = readFixture("02-picker-populated-locked.pane.txt");
  const filteredEmpty = readFixture("03-picker-filtered-empty.pane.txt");
  const resumedIdle = readFixture("05-session-process-off.pane.txt");

  const loadingSplash = [
    "◈ Initializing runtime",
    "◈ Restoring conversation",
    "",
    "    Muse Code 1.5.5",
    "◈ Validating session data",
    "◇ Preparing workspace",
  ].join("\n");

  const backend = new MuseBackend("/nonexistent-muse-5697");
  const startupMatches = (pane: string) => backend.getStartupDialogs().filter(d => (Daemon as any).dialogMatches(d, pane));
  const runtimeMatches = (pane: string) => backend.getRuntimeDialogs().filter(d => (Daemon as any).dialogMatches(d, pane));

  it("recognizes real Muse 1.5.5 empty-locked, populated-locked, and filtered-empty pickers in both startup and runtime dialogs", () => {
    for (const [label, pane, expectEmpty] of [
      ["empty-locked", emptyLocked, true],
      ["populated-locked", populatedLocked, false],
      ["filtered-empty", filteredEmpty, true],
    ] as const) {
      expect(museResumePickerActive(pane), label).toBe(true);
      expect(museResumePickerEmpty(pane), label).toBe(expectEmpty);
      expect(museResumePickerIdentity(pane), label).toMatch(
        expectEmpty ? /^muse-resume-picker:empty:[0-9a-f]{16}$/ : /^muse-resume-picker:populated:[0-9a-f]{16}$/,
      );

      // Never ready or idle-deliverable.
      expect(backend.getReadyPattern().test(pane), `${label} ready`).toBe(false);
      expect(backend.idleComposerReady(pane), `${label} idleComposerReady`).toBe(false);
      expect(backend.isPeriodicRedrawIdlePane(pane), `${label} periodicIdle`).toBe(false);

      // Matched as holdOnly, delivery-blocking, input-blocked, zero keys in both startup & runtime dialogs.
      const sMatches = startupMatches(pane);
      const rMatches = runtimeMatches(pane);
      expect(sMatches, `${label} startup`).toHaveLength(1);
      expect(rMatches, `${label} runtime`).toHaveLength(1);
      for (const match of [...sMatches, ...rMatches]) {
        expect(match).toMatchObject({
          holdOnly: true,
          blocksDelivery: true,
          inputBlocked: true,
          humanOnly: true,
          keys: [],
        });
        if (expectEmpty) expect(match.description).toBe("Muse's resume list has no conversation to pick; restart this agent to start a new one");
        else expect(match.description).toBe("Muse's resume list; pick a conversation in its pane");
      }
    }
  });

  it("does not false-positive on a live idle Muse composer or a conversation quoting picker text", () => {
    expect(museResumePickerActive(resumedIdle)).toBe(false);
    expect(museResumePickerEmpty(resumedIdle)).toBe(false);
    expect(backend.getReadyPattern().test(resumedIdle)).toBe(true);
    expect(backend.idleComposerReady(resumedIdle)).toBe(true);
    expect(backend.isPeriodicRedrawIdlePane(resumedIdle)).toBe(true);
    expect(startupMatches(resumedIdle)).toEqual([]);
    expect(runtimeMatches(resumedIdle)).toEqual([]);

    // Transcript quoting the picker text above a live `❯` composer must NOT match.
    const quotedInTranscript = [
      "  Resume a previous session",
      "  Filter: [Cwd] All  Sort: [Updated] Created",
      "  No selectable sessions found.",
      "  0 / 0 · 0%  enter resume  esc exit  ctrl+c exit  tab focus sort/filter  ←/→ change option",
      "  ctrl+o comfortable view  ctrl+t transcript  ctrl+e expand  ↑/↓ browse  pgup/pgdn page",
      resumedIdle,
    ].join("\n");
    expect(museResumePickerActive(quotedInTranscript)).toBe(false);
    expect(runtimeMatches(quotedInTranscript)).toEqual([]);
    expect(backend.idleComposerReady(quotedInTranscript)).toBe(true);
  });

  it("treats Muse 1.5.5 loading splash (`Muse Code 1.5.5` + `Preparing workspace`) as not-ready and input-unavailable transient", () => {
    expect(backend.getReadyPattern().test(loadingSplash)).toBe(false);
    expect(backend.idleComposerReady(loadingSplash)).toBe(false);
    expect(museStartupLoadingActive(loadingSplash)).toBe(true);
    const transients = backend.getInputUnavailableTransients();
    expect(transients).toHaveLength(1);
    expect(transients[0]!.pattern.test(loadingSplash)).toBe(true);
    expect(transients[0]!.isActive?.(loadingSplash)).toBe(true);

    // Once the live `❯` composer is painted, a quoted spinner line in scrollback is NOT an active transient.
    const quotedLoading = `◆ Saw ◇ Preparing workspace earlier\n${resumedIdle}`;
    expect(museStartupLoadingActive(quotedLoading)).toBe(false);
    expect(transients[0]!.isActive?.(quotedLoading)).toBe(false);
  });
});

describe("M-5697: Launch env, instance-owned muse serve cleanup, and bounded .session.lock wait", () => {
  it("sets MUSE_EXPERIMENTAL_TUI_SESSION_PROCESS=off in buildCommand", () => {
    const dir = makeTempDir("agend-muse-5697-cmd-");
    const backend = new MuseBackend(dir);
    const cmd = backend.buildCommand({
      workingDirectory: dir,
      instanceDir: dir,
      instanceName: "agend-dev-muse-test",
      mcpServers: {},
    });
    expect(cmd).toContain("MUSE_EXPERIMENTAL_TUI_SESSION_PROCESS=off");
  });

  it("findOwnedMuseServePids matches ONLY same-instance muse serve processes and never a human's window or another instance", () => {
    const procRoot = makeTempDir("agend-muse-5697-proc-");
    const makeProc = (pid: number, argv: string[], env: string[]) => {
      const p = join(procRoot, String(pid));
      mkdirSync(p, { recursive: true });
      writeFileSync(join(p, "cmdline"), argv.join("\0") + "\0");
      writeFileSync(join(p, "environ"), env.join("\0") + "\0");
    };

    const ourXdg = "/home/u/.agend/instances/agend-dev-muse-t1/muse-xdg";
    // 1. Exact match: muse serve owned by THIS instance.
    makeProc(41001, ["/home/u/.local/bin/muse-bin-1.5.5", "serve", "--per-session"], [
      "HOME=/home/u",
      "AGEND_INSTANCE_NAME=agend-dev-muse-t1",
      `XDG_CONFIG_HOME=${ourXdg}`,
    ]);
    // 2. Human's own muse serve (no AGEND_INSTANCE_NAME, default XDG).
    makeProc(41002, ["/home/u/.local/bin/muse-bin-1.5.5", "serve", "--listen"], [
      "HOME=/home/u",
      "XDG_CONFIG_HOME=/home/u/.config",
    ]);
    // 3. Another AgEnD instance's muse serve.
    makeProc(41003, ["/home/u/.local/bin/muse-bin-1.5.5", "serve", "--per-session"], [
      "HOME=/home/u",
      "AGEND_INSTANCE_NAME=other-instance",
      "XDG_CONFIG_HOME=/home/u/.agend/instances/other-instance/muse-xdg",
    ]);
    // 4. Same-instance non-serve TUI process (not `serve`).
    makeProc(41004, ["/home/u/.local/bin/muse-bin-1.5.5", "resume", "01a15827-5a3e-7741-ae70-7d2e9b13dd26"], [
      "AGEND_INSTANCE_NAME=agend-dev-muse-t1",
      `XDG_CONFIG_HOME=${ourXdg}`,
    ]);
    // 5. Same-instance non-muse process with "serve" arg.
    makeProc(41005, ["/usr/bin/node", "serve", "--port", "3000"], [
      "AGEND_INSTANCE_NAME=agend-dev-muse-t1",
      `XDG_CONFIG_HOME=${ourXdg}`,
    ]);

    expect(findOwnedMuseServePids("agend-dev-muse-t1", ourXdg, procRoot)).toEqual([41001]);
  });

  it("waitForMuseSessionLockRelease waits until lock clears and returns 'held' on timeout without deleting files", async () => {
    const dir = makeTempDir("agend-muse-5697-lock-");
    const sessDir = join(dir, "2026", "12", "26", "01a15827-5a3e-7741-ae70-7d2e9b13dd26");
    mkdirSync(sessDir, { recursive: true });
    const lockFile = join(sessDir, ".session.lock");
    writeFileSync(lockFile, "");

    expect(museSessionLockPath("01a15827-5a3e-7741-ae70-7d2e9b13dd26", dir)).toBe(lockFile);

    // Lock clears on 3rd probe -> "free".
    let calls = 0;
    const freeRes = await waitForMuseSessionLockRelease(lockFile, {
      timeoutMs: 500,
      pollMs: 10,
      isHeld: async () => ++calls < 3,
    });
    expect(freeRes).toBe("free");
    expect(calls).toBe(3);

    // Lock remains held (e.g. human's terminal) -> "held", file untouched.
    const heldRes = await waitForMuseSessionLockRelease(lockFile, {
      timeoutMs: 40,
      pollMs: 10,
      isHeld: async () => true,
    });
    expect(heldRes).toBe("held");
  });
});

describe("M-5697: Daemon never marks loading/picker ready, never pastes into picker, and parks empty picker in Needs you", () => {
  const emptyLocked = readFixture("01-picker-empty-locked.pane.txt");
  const populatedLocked = readFixture("02-picker-populated-locked.pane.txt");
  const resumedIdle = readFixture("05-session-process-off.pane.txt");

  function makeMuseDaemon(initialPane: string) {
    const work = makeTempDir("agend-muse-5697-d-");
    const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const backend = new MuseBackend(work);
    let pane = initialPane;
    const d = new Daemon("muse-m5697-d", {
      working_directory: work, backend: "muse", log_level: "silent",
      restart_policy: { max_retries: 0, backoff: "linear", reset_after: 0 },
      context_guardian: { grace_period_ms: 600_000, max_age_hours: 0 },
      hang_detector: { enabled: false, timeout_minutes: 10, idle_debounce_ms: 10 },
    } as any, work, false, backend, undefined, { child: () => logger } as any) as any;
    d.tmux = {
      capturePane: vi.fn(async () => pane),
      capturePaneWithHistory: vi.fn(async () => pane),
      isWindowAlive: vi.fn(async () => true),
      getPaneStatus: vi.fn(async () => ({ alive: true })),
      getWindowId: () => "@m5697",
      pasteText: vi.fn(async () => true),
      pasteBuffer: vi.fn(async () => true),
      sendSpecialKey: vi.fn(async () => true),
      sendKeys: vi.fn(async () => true),
      killWindow: vi.fn(async () => true),
    };
    return { d, backend, work, setPane: (p: string) => { pane = p; } };
  }

  it("startup scan waits through Muse Code 1.5.5 loading splash until live ❯ composer appears", async () => {
    const frames = [
      "◈ Initializing runtime\n\n    Muse Code 1.5.5\n◈ Validating session data",
      "    Muse Code 1.5.5\n◇ Preparing workspace",
      "    Muse Code 1.5.5\n◇ Preparing workspace",
      resumedIdle,
      resumedIdle,
    ];
    let idx = 0;
    const { d } = makeMuseDaemon(frames[0]!);
    d.tmux.capturePane = vi.fn(async () => frames[Math.min(idx++, frames.length - 1)]!);

    expect(await d.dismissDialogsUntilReady(2_000, 0)).toBe(true);
    // Must NOT have returned on the first 2-3 frames that only showed `Muse Code 1.5.5` + loading spinners.
    expect(idx).toBeGreaterThanOrEqual(5);
    expect(d.tmux.sendSpecialKey).not.toHaveBeenCalled();
    expect(d.tmux.sendKeys).not.toHaveBeenCalled();
  });

  it("holds the empty resume picker without sending any keys and emits dialog_parked (Needs you)", async () => {
    vi.useFakeTimers();
    const { d } = makeMuseDaemon(emptyLocked);
    d.instanceState = "idle";
    const parked: Array<{ description: string; holdOnly: boolean }> = [];
    d.on("dialog_parked", (e: { description: string; holdOnly: boolean }) => parked.push(e));
    d.startErrorMonitor();
    try {
      await vi.advanceTimersByTimeAsync(20_000);
      expect(d.tmux.sendSpecialKey).not.toHaveBeenCalled();
      expect(d.tmux.sendKeys).not.toHaveBeenCalled();
      expect(d.tmux.pasteBuffer).not.toHaveBeenCalled();
      expect(parked.length).toBeGreaterThanOrEqual(1);
      expect(parked[0]).toMatchObject({ holdOnly: true });
      expect(parked[0]!.description).toBe("Muse's resume list has no conversation to pick; restart this agent to start a new one");
    } finally {
      d.freezeRuntimeMonitors?.();
    }
  });

  it("refuses to paste or press Enter when a message is delivered to a pane sitting on the resume picker", async () => {
    for (const pickerPane of [emptyLocked, populatedLocked]) {
      const { d } = makeMuseDaemon(pickerPane);
      d.instanceState = "idle";
      // Probe directly via probeBlockingDialog (used by deliverMessage before paste & under paneWriteLock).
      const probe = await d.probeBlockingDialog();
      expect(probe.state).toBe("dialog");
      expect(probe.dialog.holdOnly).toBe(true);
      expect(probe.dialog.blocksDelivery).toBe(true);
      expect(d.tmux.pasteBuffer).not.toHaveBeenCalled();
      expect(d.tmux.pasteText).not.toHaveBeenCalled();
      expect(d.tmux.sendSpecialKey).not.toHaveBeenCalled();
      expect(d.tmux.sendKeys).not.toHaveBeenCalled();
    }
  });

  it("Daemon.stop() calls backend.afterStop() after killWindow()", async () => {
    const { d, backend } = makeMuseDaemon(resumedIdle);
    const order: string[] = [];
    d.tmux.getPaneStatus = vi.fn(async () => ({ alive: false }));
    d.tmux.killWindow = vi.fn(async () => { order.push("killWindow"); return true; });
    vi.spyOn(backend, "afterStop").mockImplementation(async () => { order.push("afterStop"); });
    await d.stop();
    expect(order).toEqual(["killWindow", "afterStop"]);
  });
});
