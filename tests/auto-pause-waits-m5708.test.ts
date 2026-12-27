/**
 * M-5708: a pause AgEnD starts by itself on an idle agent (idle time, warm limit) waits while a prompt for a person is on
 * screen. Ending the CLI there would lose the question. A person's own pause, stop and a pause for a failed sign-in or
 * turn go on as before.
 *
 * Screens are the repository's captures of the real CLIs. The daemon runs with a stand-in for tmux that keeps every key;
 * no CLI, no tmux, no fleet; process signals are recorded, never sent.
 */
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { writeLastInboundAt } from "../src/auto-pause.js";
import { ClaudeCodeBackend } from "../src/backend/claude-code.js";
import { MuseBackend } from "../src/backend/muse.js";
import { Daemon } from "../src/daemon.js";
import { FleetManager } from "../src/fleet-manager.js";
import { writePausedMarker } from "../src/pause-marker.js";

const pane = (file: string) => readFileSync(join("tests/fixtures", file), "utf8");
const muse = new MuseBackend("/tmp/agend-m5708"), claude = new ClaudeCodeBackend("/tmp/agend-m5708");
const IDLE = pane("muse-1.5.5/echo-idle.pane.txt"), QUESTION = pane("muse-1.5.5/question.pane.txt");
const HELD: Array<[string, any]> = [
  ...["question", "question-multi", "question-narrow", "question-review", "approval-stage"].map((n): [string, any] => [`muse-1.5.5/${n}.pane.txt`, muse]),
  // M-5712: a permission prompt behind text left in the input box (by a person, or by a paste).
  ...["2.1.339", "2.1.340", "2.1.341", "2.1.346"].flatMap((v) => ["perm-unsent-waiting", "perm-then-paste", "danger-then-paste"].map((n): [string, any] => [`claude-${v}-${n}.pane.txt`, claude])),
  ["claude-2.1.352-m4781-read-outside-card.pane.txt", claude],   // a card no dialog of the backend knows, before its minute is over
];

const dirs: string[] = [];
afterEach(() => { vi.restoreAllMocks(); for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

/** An agent nobody has written to for hours, with a one-minute idle limit; its execution state reads idle. */
function rig(first: string | Error, backend: any = muse) {
  const dir = mkdtempSync(join(tmpdir(), "agend-m5708-")); dirs.push(dir);
  writeFileSync(join(dir, "window-id"), "@1"); writeLastInboundAt(dir, Date.now() - 5 * 3_600_000);
  const quiet = { debug() {}, info() {}, warn() {}, error() {} };
  const d = new Daemon("m5708", { working_directory: dir, backend: "muse", auto_pause_after: 1, restart_policy: { max_retries: 0, backoff: "linear", reset_after: 0 },
    context_guardian: { grace_period_ms: 600_000, max_age_hours: 0 }, hang_detector: { enabled: false, timeout_minutes: 10, idle_debounce_ms: 10 }, log_level: "silent",
  } as never, dir, false, backend, undefined, { child: () => quiet } as never) as any;
  const keys: string[] = [], signals: string[] = [], asked: string[] = [];
  let alive = true;
  const r = { d, keys, signals, asked, shows: first };
  d.tmux = {
    getWindowId: () => "@1", killWindow: async () => {}, getPaneStatus: async () => ({ alive }),
    capturePane: async () => { if (r.shows instanceof Error) throw r.shows; return r.shows; },
    sendKeys: async (text: string) => { keys.push(text); r.shows = IDLE.replace(/^❯\s*$/m, `❯ ${text}`); return true; },
    sendSpecialKey: async (k: string) => { keys.push(k); if (k === "Enter") alive = false; return true; },
  };
  d.checkpointSessionId = async () => {};
  d.killProcessTree = async (signal: string) => { signals.push(signal); alive = false; };
  d.instanceState = "idle";
  d.on("auto_pause_requested", (e: { reason: string }) => asked.push(e.reason));
  return r;
}
const idleReading = (r: ReturnType<typeof rig>) => r.d.applyInstanceStateSnapshot({ state: "idle", observedAt: Date.now(), stateChangedAt: Date.now(), unchangedForMs: 0 }, r.shows);

describe.each(["idle", "warm_cap"] as const)("a pause for %s", (reason) => {
  it.each(HELD)("waits while %s is on screen, and goes on once it is gone", async (file, backend) => {
    const r = rig(pane(file), backend);
    await r.d.pause(reason);
    expect(r.d.isPaused).toBe(false);
    expect(r.keys).toEqual([]);
    expect(r.signals).toEqual([]);

    r.d.backend = muse; r.shows = IDLE;
    await r.d.pause(reason);
    expect(r.d.isPaused).toBe(true);
    expect(r.keys).toEqual(["/quit", "Enter"]);
  });
  it.each([["muse-1.4.28/transcript-quote.pane.txt", muse], ["claude-2.1.296-numbered-output-after-turn.pane.txt", claude]])("isn't held up by a list quoted in the conversation: %s", async (file, backend) => {
    const r = rig(pane(file), backend);
    await r.d.pause(reason);
    expect(r.d.isPaused).toBe(true);
  });
  it.each([
    ["only its last row, as the end of an answer", (live: string) => live.replace(/^ Do you want to proceed\?[^]*?(?=^ {2}Send or clear)/m, "● Claude shows this row while text is unsent:\n\n")],
    ["all of it, quoted in an answer", (live: string) => { const rows = live.split("\n"), box = rows.lastIndexOf(rows.filter((row) => row.startsWith("❯")).pop()!); return rows.map((row, i) => (i < box - 1 && row ? `  ${row}` : row)).join("\n"); }],
    ["with an answer below it", (live: string) => live.replace(/^( {2}Send or clear[^\n]*)$/m, "$1\n\n● Done.")],
    ["with nothing left in the input box", (live: string) => live.replace(/^❯ typed meanwhile.*$|^❯\u00a0typed meanwhile.*$/m, "❯ ")],
  ])("isn't held up by Claude's waiting row %s", async (_what, change) => {
    const live = pane("claude-2.1.346-perm-unsent-waiting.pane.txt"), shown = change(live);
    expect(shown).not.toBe(live); expect(shown).toContain("Send or clear your message to answer"); expect(shown).toMatch(/^❯/m);
    expect(claude.promptBehindUnsentText(live)).toBe(true);
    expect(claude.promptBehindUnsentText(shown)).toBe(false);
    const r = rig(shown, claude);
    await r.d.pause(reason);
    expect(r.d.isPaused).toBe(true);
  });
  it("doesn't end the turn an answer has just set off, while the state still reads idle", async () => {
    const r = rig(pane("muse-1.4.6/echo-busy.pane.txt"));
    await r.d.pause(reason);
    expect(r.d.isPaused).toBe(false);
    expect(r.signals).toEqual([]);
  });
  it("goes on when the screen can't be read, as before", async () => {
    const r = rig(new Error("tmux is gone"));
    await r.d.pause(reason);
    expect(r.d.isPaused).toBe(true);
  });
});

it("M-5712: of all recorded Claude screens, only the prompts behind unsent text are read as such", () => {
  const files = readdirSync("tests/fixtures", { recursive: true }).map(String).filter((f) => f.endsWith(".pane.txt") && f.includes("claude"));
  expect(files.length).toBeGreaterThan(300);
  const seen = files.filter((f) => claude.promptBehindUnsentText(pane(f)));
  expect(seen.sort()).toEqual(files.filter((f) => /(?:perm-unsent-waiting|perm-then-paste|danger-then-paste)\.pane\.txt$/.test(f)).sort());
});

describe("the idle time", () => {
  it("asks for no pause while a question is on screen, by the screen alone (no dialog has blocked the input here); and asks once it is gone", async () => {
    const r = rig(QUESTION);
    expect(r.d.inputBlockedDialogKey).toBeNull();
    idleReading(r); idleReading(r);
    expect(r.asked).toEqual([]);
    r.shows = IDLE;
    idleReading(r); idleReading(r);
    expect(r.asked).toEqual(["idle"]);
  });
  it("a question that came up after the request still stops the pause, and the next idle reading asks again", async () => {
    const r = rig(IDLE);
    idleReading(r);
    expect(r.asked).toEqual(["idle"]);
    r.shows = QUESTION;
    await r.d.pause("idle");
    expect(r.d.isPaused).toBe(false);
    r.shows = IDLE;
    idleReading(r);
    expect(r.asked).toEqual(["idle", "idle"]);
  });
});

describe("what a person or a failure asks for is unchanged", () => {
  it.each(["operator", "auth", "stale_auth", "error", "quota"] as const)("a pause for %s ends the CLI with the question on screen, without a key", async (reason) => {
    const r = rig(QUESTION);
    await r.d.pause(reason);
    expect(r.d.isPaused).toBe(true);
    expect(r.keys).toEqual([]);
    expect(r.signals).toEqual(["SIGTERM"]);
  });
  it("so does a stop", async () => {
    const r = rig(QUESTION);
    await r.d.stop();
    expect(r.keys).toEqual([]);
    expect(r.signals).toEqual(["SIGTERM"]);
  });
});

describe("the warm limit", () => {
  function fleet() {
    const dir = mkdtempSync(join(tmpdir(), "agend-m5708-fleet-")); dirs.push(dir);
    const fm = new FleetManager(dir) as any, instances: Record<string, unknown> = {};
    for (const [i, name] of ["asks", "rests"].entries()) {
      instances[name] = { working_directory: dir };
      const at = join(dir, "instances", name); mkdirSync(at, { recursive: true });
      writeLastInboundAt(fm.getInstanceDir(name), 1_000 + i);   // "asks" is the one idle for longest
      fm.lifecycle.daemons.set(name, { isPaused: false, getProcessStatus: () => "running" });
    }
    fm.fleetConfig = { defaults: { warm_cap: 1 }, instances };
    vi.spyOn(fm, "getInstanceStatus").mockReturnValue("running");
    vi.spyOn(fm, "getInstanceExecutionState").mockReturnValue("idle");
    const open = { phase: "waiting", stale: false, suspected: false };
    const interaction = vi.spyOn(fm, "getInstanceInteraction").mockImplementation(((name: string) => (name === "asks" ? open : null)) as never);
    const pause = vi.spyOn(fm.lifecycle, "pause").mockResolvedValue(undefined);
    return { fm, pause, interaction };
  }
  it("pauses the next idle agent, not the one that waits for an answer", () => {
    const { fm, pause, interaction } = fleet();
    fm.enforceWarmCap();
    expect(pause.mock.calls).toEqual([["rests", "warm_cap"]]);
    expect(fm.lruUnleasedIdle("nobody")).toBeUndefined();   // "rests" is being paused already; "asks" is no candidate

    fm.warmCapEvicting.clear(); pause.mockClear(); interaction.mockReturnValue(null as never);
    expect(fm.lruUnleasedIdle("nobody")).toBe("asks");
    fm.enforceWarmCap();
    expect(pause.mock.calls).toEqual([["asks", "warm_cap"]]);
  });

  // M-5711: here the daemons are real and read real screens; only waking the target is a stand-in (it would start a CLI).
  it("a wake with no free slot: the agent with a new Muse question puts its pause off, and the next idle one makes room", async () => {
    const dir = mkdtempSync(join(tmpdir(), "agend-m5711-")); dirs.push(dir);
    const fm = new FleetManager(dir) as any, asks = rig(QUESTION), rests = rig(IDLE), later = rig(IDLE);
    fm.fleetConfig = { defaults: { warm_cap: 3, warm_overflow: 0, delivery_worker: "wake_only" }, instances: {} };
    for (const [i, [name, r]] of Object.entries({ asks, rests, later, sleeps: null }).entries()) {
      fm.fleetConfig.instances[name] = { working_directory: dir };
      mkdirSync(fm.getInstanceDir(name), { recursive: true });
      writeLastInboundAt(fm.getInstanceDir(name), 1_000 + i);   // "asks" is the one idle for longest
      if (r) { fm.lifecycle.daemons.set(name, r.d); fm.instanceStateCache.set(name, { state: "idle" }); } else writePausedMarker(fm.getInstanceDir(name), 1_000, "idle");
    }
    vi.spyOn(fm, "getInstanceStatus").mockImplementation(((name: string) => (fm.lifecycle.daemons.get(name)?.isPaused === false ? "running" : "paused")) as never);
    const wake = vi.spyOn(fm.lifecycle, "wake").mockResolvedValue(undefined);
    fm.wakeCoordinator = fm.createWakeCoordinator();
    try {
      expect(fm.lruUnleasedIdle("sleeps")).toBe("asks");   // the Fleet doesn't know about the question yet
      await fm.explicitWake("sleeps");
      expect(wake).toHaveBeenCalledOnce();
      expect([asks, rests, later].map((r) => r.d.isPaused)).toEqual([false, true, false]);
      expect([asks.keys, asks.signals, later.keys, later.signals]).toEqual([[], [], [], []]);
      expect(rests.keys).toEqual(["/quit", "Enter"]);
      expect(rests.signals).toEqual([]);
    } finally { fm.wakeCoordinator.stop(); }
  });
});
