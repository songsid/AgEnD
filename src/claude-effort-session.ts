/**
 * M-4467: one agent's Claude Code effort, changed for its running session only, never the credential profile's default.
 *
 * `/effort <level>` saves the level into the profile's settings.json (`modelSettings.<model>.effortLevel`), which every
 * agent on that profile with no effort of its own then starts at (verified on claude 2.1.346, every launch shape:
 * scripts/manual/claude-version-audit/m4467-effort.sh). The picker (`/effort` alone) applies a level to this session only
 * with `s` (m4467-picker.sh). So, in an idle pane:
 *   1. read the profile's settings.json as it is (its bytes, or that it is absent);
 *   2. type `/effort` and Enter, and wait for the picker (claude-effort-picker.ts reads it);
 *   3. move the slider from the level it marks to the one asked, check it stands there, and press `s`;
 *   4. wait for the statusline to report the level (the CLI's own word for what the session runs at);
 *   5. compare the profile's settings.json with what was read: if the CLI wrote it anyway, put the bytes back (and say so).
 * Anything not confirmed is reported as such, the picker closed with Escape when it is still up: the fleet then restarts the
 * agent when it is idle, and the launch carries the effort (fleet.yaml already holds it, `--effort`). The agent's own
 * effort is never typed as `/effort <level>`.
 */
import { claudeEffortPickerKeys, readClaudeEffortPicker } from "./backend/claude-effort-picker.js";

export type ClaudeEffortSessionOutcome =
  | { outcome: "switched"; restored: boolean }
  | { outcome: "not_confirmed"; reason: "picker" | "slider" | "statusline" | "gone"; restored: boolean };

export interface ClaudeEffortSessionDeps {
  /** The pane as drawn now. */
  capture(): Promise<string>;
  /** Literal text typed into the pane (tmux send-keys -l). */
  type(text: string): Promise<boolean>;
  /** One key. */
  key(key: "Enter" | "Escape" | "Left" | "Right"): Promise<boolean>;
  /** The effort level the CLI's statusline last reported (statusline.json `effort.level`), or null. */
  statuslineLevel(): string | null;
  /** The profile's settings.json bytes, or null when there is none. */
  readProfileSettings(): Buffer | null;
  /** Put the profile's settings.json back as it was read (null: there was none). */
  restoreProfileSettings(before: Buffer | null): void;
  /** Whether this pane is still the one the change was asked for (same launch); false stops at once. */
  current(): boolean;
  sleep(ms: number): Promise<void>;
  /** A monotonic clock, in ms. */
  now(): number;
  warn(fields: Record<string, unknown>, message: string): void;
}

/** How long each wait lasts: the picker to open, the slider to move, the statusline to report. */
export const CLAUDE_EFFORT_SESSION_WAITS = { pickerMs: 6_000, sliderMs: 3_000, statuslineMs: 10_000, pollMs: 200 } as const;

const sameBytes = (a: Buffer | null, b: Buffer | null) => (a === null || b === null ? a === b : a.equals(b));

/** Change this session's effort to `level` through the picker. The pane must be idle (the caller's gate). Never throws. */
export async function runClaudeEffortSession(level: string, deps: ClaudeEffortSessionDeps,
  waits: { pickerMs: number; sliderMs: number; statuslineMs: number; pollMs: number } = CLAUDE_EFFORT_SESSION_WAITS): Promise<ClaudeEffortSessionOutcome> {
  let before: Buffer | null = null;
  try { before = deps.readProfileSettings(); } catch { before = null; }
  let restored = false;
  // Whatever happens below, the profile's settings.json ends as it was read.
  const keepProfile = () => {
    let now: Buffer | null;
    try { now = deps.readProfileSettings(); } catch { return; }
    if (sameBytes(now, before)) return;
    try {
      deps.restoreProfileSettings(before);
      restored = true;
      deps.warn({ level, before: before?.length ?? null, after: now?.length ?? null },
        "Claude effort change: the CLI wrote the profile's settings.json anyway; put back as it was");
    } catch (err) {
      deps.warn({ level, err: (err as Error).message }, "Claude effort change: could not put the profile's settings.json back");
    }
  };
  const waitFor = async <T>(ms: number, probe: () => Promise<T | null>): Promise<T | null> => {
    const deadline = deps.now() + ms;
    for (;;) {
      if (!deps.current()) return null;
      const got = await probe();
      if (got !== null) return got;
      if (deps.now() >= deadline) return null;
      await deps.sleep(waits.pollMs);
    }
  };
  const fail = async (reason: "picker" | "slider" | "statusline" | "gone"): Promise<ClaudeEffortSessionOutcome> => {
    // Still open: cancelled (esc), so nothing is left waiting for a key.
    if (deps.current() && readClaudeEffortPicker(await deps.capture().catch(() => "")) !== null) await deps.key("Escape").catch(() => false);
    keepProfile();
    return { outcome: "not_confirmed", reason, restored };
  };
  try {
    if (!deps.current()) return { outcome: "not_confirmed", reason: "gone", restored };
    if (!await deps.type("/effort") || !await deps.key("Enter")) return await fail("picker");
    const picker = await waitFor(waits.pickerMs, async () => readClaudeEffortPicker(await deps.capture().catch(() => "")));
    if (!picker) return await fail(deps.current() ? "picker" : "gone");
    const keys = claudeEffortPickerKeys(picker, level);
    if (!keys) return await fail("slider");
    for (const k of keys) if (!await deps.key(k as "Left" | "Right")) return await fail("slider");
    const there = await waitFor(waits.sliderMs, async () => {
      const now = readClaudeEffortPicker(await deps.capture().catch(() => ""));
      return now && now.at === level ? now : null;
    });
    if (!there) return await fail(deps.current() ? "slider" : "gone");
    if (!await deps.type("s")) return await fail("slider");
    const confirmed = await waitFor(waits.statuslineMs, async () => (deps.statuslineLevel() === level ? true : null));
    keepProfile();
    if (!confirmed) return await fail(deps.current() ? "statusline" : "gone");
    return { outcome: "switched", restored };
  } catch (err) {
    deps.warn({ level, err: (err as Error).message }, "Claude effort change failed");
    keepProfile();
    return { outcome: "not_confirmed", reason: "picker", restored };
  }
}
