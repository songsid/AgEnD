/**
 * M-3933: agy 1.5.20's error-retry prompt ("Press enter to retry your last message, or esc to dismiss") is held, never
 * answered. Enter would resend the failed message, so a pasted delivery could be lost or the old one duplicated.
 *
 * The prompt's live layout is not captured: an isolated 1.5.20 gateway rig never shows it (500/400/429, a dropped stream,
 * a refused connection, an empty reply, Esc during the retry wait, --continue after a failure). So the positives are
 * synthetic: the binary's exact literal placed on a REAL captured 1.5.20 error screen. The negatives are those real
 * captures, which must read exactly as before: no dialog, idle after the error, busy during agy's own retry loop.
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AntigravityBackend } from "../src/backend/antigravity.js";
import { Daemon } from "../src/daemon.js";

const dir = join(import.meta.dirname, "fixtures/agy-1.5.20-retry-m3933");
const fixture = (name: string) => readFileSync(join(dir, name), "utf8");
const LINE = fixture("binary-literal.txt").split("\n").find(l => l && !l.startsWith("#"))!;
const backend = () => new AntigravityBackend("/nonexistent-agy-3933", "/nonexistent-home", "/nonexistent-agend");
const matches = (pane: string) => backend().getRuntimeDialogs().filter(dialog => (Daemon as any).dialogMatches(dialog, pane));
const errorIdle = fixture("captured-error-500-idle.txt");

const POSITIVES = ["synthetic-retry-prompt-footer.txt", "synthetic-retry-prompt-below-error.txt"];
const CAPTURED = [
  "captured-error-500-idle.txt", "captured-network-error-idle.txt", "captured-error-429-idle-fullscreen.txt",
  "captured-interrupted-idle.txt", "captured-resume-after-failed-idle.txt", "captured-retrying-busy.txt",
];

describe("agy 1.5.20 error-retry prompt (M-3933)", () => {
  it("pins the binary's exact literal", () => {
    expect(LINE).toBe("Press enter to retry your last message, or esc to dismiss");
  });

  it.each(POSITIVES)("%s: one hold-only dialog that holds deliveries, owns input, has no keys and names the line", name => {
    const found = matches(fixture(name));
    expect(found).toHaveLength(1);
    const d = found[0]!;
    expect(d.holdOnly).toBe(true);
    expect(d.blocksDelivery).toBe(true);
    expect(d.inputBlocked).toBe(true);
    expect(d.keys).toEqual([]);
    expect(d.answeredByAgend).toBeUndefined();
    expect(d.description).toContain(LINE);
  });

  it.each([
    ["with CRLF line ends", errorIdle.replace(/\? for shortcuts[^\n]*/, LINE).replace(/\n/g, "\r\n")],
    ["after one leading glyph", errorIdle.replace(/\? for shortcuts[^\n]*/, `↻ ${LINE}`)],
    ["with one leading space and trailing spaces", errorIdle.replace(/\? for shortcuts[^\n]*/, ` ${LINE}   `)],
  ])("is recognised %s", (_label, pane) => {
    expect(matches(pane)).toHaveLength(1);
  });

  it.each(CAPTURED)("%s (real 1.5.20 capture): no dialog — the normal ⚠ error / Error ID path is unchanged", name => {
    expect(matches(fixture(name))).toEqual([]);
  });

  it("the real captures read as before: idle after an error, an interrupt or a resume; busy during agy's retry loop; no error pattern", () => {
    const b = backend();
    for (const name of CAPTURED) {
      const pane = fixture(name);
      expect(b.getReadyPattern().test(pane), name).toBe(true);
      expect(b.getBusyPattern().test(pane), name).toBe(name === "captured-retrying-busy.txt");
      expect(b.getErrorPatterns().find(e => e.pattern.test(pane)), name).toBeUndefined();
    }
  });

  it.each([
    ["an indented reply line (agy indents replies two columns)", errorIdle.replace(/\? for shortcuts[^\n]*/, `  ${LINE}`)],
    ["a prompt echo / draft row", errorIdle.replace(/^>\s*$/m, `> ${LINE}`)],
    ["the line inside a sentence", errorIdle.replace(/\? for shortcuts[^\n]*/, `agy said: ${LINE}`)],
    ["the line with more text after it", errorIdle.replace(/\? for shortcuts[^\n]*/, `${LINE} now`)],
    ["the line inside an open code fence", errorIdle.replace(/^(⚠ rig error 500)$/m, "```text\n$1").replace(/\? for shortcuts[^\n]*/, LINE)],
    ["the line far up in the scrollback", `${LINE}\n` + Array.from({ length: 10 }, (_, i) => `  reply row ${i}`).join("\n") + "\n" + errorIdle],
    ["a different wording", errorIdle.replace(/\? for shortcuts[^\n]*/, LINE.replace("retry", "resend"))],
  ])("is not a live prompt: %s", (_label, pane) => {
    expect(matches(pane)).toEqual([]);
  });

});

const dirs: string[] = [];
afterEach(() => { vi.useRealTimers(); for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
function daemonOn(initial: string) {
  const work = mkdtempSync(join(tmpdir(), "agend-agy-3933-")); dirs.push(work);
  const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const d = new Daemon("agy-retry-3933", {
    working_directory: work, backend: "antigravity", log_level: "silent",
    restart_policy: { max_retries: 0, backoff: "linear", reset_after: 0 },
    context_guardian: { grace_period_ms: 600_000, max_age_hours: 0 },
    hang_detector: { enabled: false, timeout_minutes: 10, idle_debounce_ms: 10 },
  } as any, work, false, backend(), undefined, { child: () => logger } as any) as any;
  const state = { pane: initial };
  d.instanceState = "idle";
  d.tmux = {
    capturePane: vi.fn(async () => state.pane), capturePaneWithHistory: vi.fn(async () => state.pane),
    isWindowAlive: vi.fn(async () => true), getWindowId: () => "@owned-stub",
    pasteText: vi.fn(async () => true), pasteBuffer: vi.fn(async () => true), sendSpecialKey: vi.fn(async () => true), sendKeys: vi.fn(async () => true),
  };
  return { d, state };
}

describe("the daemon with the prompt on screen (M-3933)", () => {
  it("the delivery gate holds while it shows and is clear on the real error screen", async () => {
    const { d, state } = daemonOn(fixture("synthetic-retry-prompt-footer.txt"));
    try {
      const held = await d.probeBlockingDialog();
      expect(held.state).toBe("dialog");
      expect(held.dialog.description).toContain(LINE);
      expect(d.paneAuthoritativelyIdle(state.pane)).toBe(false);
      state.pane = errorIdle;
      expect((await d.probeBlockingDialog()).state).toBe("clear");
    } finally { d.freezeRuntimeMonitors?.(); }
  });

  it("never presses Enter or Esc on it, and reports it for a person with the agent's name and the line", async () => {
    vi.useFakeTimers(); vi.setSystemTime(new Date("2026-11-29T14:00:00Z"));
    const { d } = daemonOn(fixture("synthetic-retry-prompt-below-error.txt"));
    const parked: any[] = [];
    d.on("dialog_parked", (e: any) => parked.push(e));
    d.startErrorMonitor();
    try {
      await vi.advanceTimersByTimeAsync(5 * 60_000);
      expect(d.tmux.sendSpecialKey).not.toHaveBeenCalled();
      expect(d.tmux.pasteText).not.toHaveBeenCalled();
      expect(d.tmux.pasteBuffer).not.toHaveBeenCalled();
      expect(d.tmux.sendKeys).not.toHaveBeenCalled();
      expect(parked.length).toBeGreaterThanOrEqual(1);
      expect(parked[0]).toMatchObject({ name: "agy-retry-3933", holdOnly: true });
      expect(parked[0].description).toContain(LINE);
      expect(String(parked[0].screen ?? "")).toContain(LINE);
    } finally { d.freezeRuntimeMonitors(); }
  });
});
