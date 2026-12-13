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
 *   5. compare the profile's settings.json with what was read: if its effort keys (`effortLevel`, `modelSettings.*.effortLevel`)
 *      changed, put back only those (and say so). The session-only path writes nothing (the probe), so a change there is more
 *      likely someone else's — another agent's /model, the user's own sessions on ~/.claude — and every other change stays
 *      (Fable on #5217). A file that does not parse is left as it is.
 * Anything not confirmed is reported as such, the picker closed with Escape when it is still up: the fleet then restarts the
 * agent when it is idle, and the launch carries the effort (fleet.yaml already holds it, `--effort`). The agent's own
 * effort is never typed as `/effort <level>`.
 */
import { claudeEffortPickerKeys, readClaudeEffortPicker } from "./backend/claude-effort-picker.js";
import { readClaudeInputBox } from "./backend/claude-code.js";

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
  /** Write the profile's settings.json (null: remove it — there was none). Throws to refuse (a symlink, say). */
  writeProfileSettings(bytes: Buffer | null): void;
  /** Delete characters before the cursor in the input box. */
  erase(count: number): Promise<boolean>;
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

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);
const own = (o: Obj | undefined, k: string) => !!o && Object.hasOwn(o, k);
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/**
 * The profile's settings.json with only its effort keys (`effortLevel`, `modelSettings.<model>.effortLevel`) put back as they
 * were in `before`; every other key as it is now. `keep`: nothing to write — the effort keys did not change, or either
 * version is not a JSON object. `write: null`: remove the file (there was none, and nothing else is in it now).
 */
export function revertEffortKeys(before: Buffer | null, now: Buffer | null): { write: Buffer | null } | { keep: "unchanged" | "unparsable" } {
  let a: unknown, n: unknown;
  try { a = before === null ? {} : JSON.parse(before.toString("utf8")); n = now === null ? {} : JSON.parse(now.toString("utf8")); }
  catch { return { keep: "unparsable" }; }
  if (!isObj(a) || !isObj(n)) return { keep: "unparsable" };
  if ((own(a, "modelSettings") && !isObj(a.modelSettings)) || (own(n, "modelSettings") && !isObj(n.modelSettings))) return { keep: "unparsable" };
  const out = structuredClone(n) as Obj;
  let changed = false;
  if (own(a, "effortLevel") !== own(n, "effortLevel") || !same(a.effortLevel, n.effortLevel)) {
    changed = true;
    if (own(a, "effortLevel")) out.effortLevel = a.effortLevel; else delete out.effortLevel;
  }
  const am = (a.modelSettings ?? {}) as Obj, nm = (n.modelSettings ?? {}) as Obj;
  for (const model of new Set([...Object.keys(am), ...Object.keys(nm)])) {
    const ae = isObj(am[model]) ? am[model] as Obj : undefined, ne = isObj(nm[model]) ? nm[model] as Obj : undefined;
    if (own(ae, "effortLevel") === own(ne, "effortLevel") && same(ae?.effortLevel, ne?.effortLevel)) continue;
    if (own(nm, model) && !isObj(nm[model])) return { keep: "unparsable" };
    changed = true;
    const ms = (isObj(out.modelSettings) ? out.modelSettings : (out.modelSettings = {})) as Obj;
    const entry = (isObj(ms[model]) ? ms[model] : (ms[model] = {})) as Obj;
    if (own(ae, "effortLevel")) entry.effortLevel = ae!.effortLevel; else delete entry.effortLevel;
    if (Object.keys(entry).length === 0 && !own(am, model)) delete ms[model];
  }
  if (isObj(out.modelSettings) && Object.keys(out.modelSettings).length === 0 && !own(a, "modelSettings")) delete out.modelSettings;
  if (!changed) return { keep: "unchanged" };
  if (before === null && Object.keys(out).length === 0) return { write: null };
  return { write: Buffer.from(`${JSON.stringify(out, null, 2)}\n`) };
}

/** Change this session's effort to `level` through the picker. The pane must be idle (the caller's gate). Never throws. */
export async function runClaudeEffortSession(level: string, deps: ClaudeEffortSessionDeps,
  waits: { pickerMs: number; sliderMs: number; statuslineMs: number; pollMs: number } = CLAUDE_EFFORT_SESSION_WAITS): Promise<ClaudeEffortSessionOutcome> {
  let before: Buffer | null = null;
  try { before = deps.readProfileSettings(); } catch { before = null; }
  let restored = false;
  // Whatever happens below, the profile's effort keys end as they were read (every other change in the file stays).
  const keepProfile = () => {
    let now: Buffer | null;
    try { now = deps.readProfileSettings(); } catch { return; }
    if (sameBytes(now, before)) return;
    const fix = revertEffortKeys(before, now);
    if ("keep" in fix) {
      if (fix.keep === "unparsable") deps.warn({ level }, "Claude effort change: the profile's settings.json changed and does not read as JSON; left as it is");
      return;
    }
    try {
      deps.writeProfileSettings(fix.write);
      restored = true;
      deps.warn({ level }, "Claude effort change: the profile's effort setting changed during the change; put back as it was");
    } catch (err) {
      deps.warn({ level, err: (err as Error).message }, "Claude effort change: could not put the profile's effort setting back");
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
    if (!confirmed) {
      // The picker closed before the `s` (Fable on #5217): it is in the input box now — taken back so it never prefixes a delivery.
      const pane = deps.current() ? await deps.capture().catch(() => "") : "";
      if (readClaudeEffortPicker(pane) === null && readClaudeInputBox(pane)?.text === "s") await deps.erase(1).catch(() => false);
      return await fail(deps.current() ? "statusline" : "gone");
    }
    return { outcome: "switched", restored };
  } catch (err) {
    deps.warn({ level, err: (err as Error).message }, "Claude effort change failed");
    keepProfile();
    return { outcome: "not_confirmed", reason: "picker", restored };
  }
}
