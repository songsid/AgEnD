import { readFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";

/** `<instance>/crash-state.json`, read at the next start. One reading of it, for the daemon that starts and for what prepares the start (M-5961). */
export interface CrashState { resumeFailed?: unknown; resumeDisabled?: unknown; reason?: unknown; crashesInWindow?: unknown; lastCrashAt?: unknown }

/** A crash loop's own mark: the session is not proven broken, so the next start still tries to resume it. */
export function isCrashLoopMark(state: CrashState): boolean {
  return (state.reason === undefined || state.reason === "crash_loop")
    && Number.isInteger(state.crashesInWindow) && (state.crashesInWindow as number) >= 3
    && Number.isFinite(state.lastCrashAt) && (state.lastCrashAt as number) > 0;
}
/** The next start begins a new conversation: the resumed one died at once, or a fresh start was asked for. */
export function startsFresh(state: CrashState | null | undefined): boolean {
  return state?.resumeFailed === true || state?.resumeDisabled === true && !isCrashLoopMark(state);
}
/** Takes back a fresh-start mark that was written for `reason`; any other mark stays. */
export function clearFreshStartMark(instanceDir: string, reason: string): void {
  const path = join(instanceDir, "crash-state.json");
  try { const state = JSON.parse(readFileSync(path, "utf8")) as CrashState | null; if (state?.resumeDisabled === true && state.reason === reason) unlinkSync(path); } catch { /* none, or not ours */ }
}
