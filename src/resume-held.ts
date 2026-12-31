import { readFileSync } from "node:fs";
import { join } from "node:path";

/** #1217: unproven resume failures, kept across Daemon instances, keyed by session id. */
export const RESUME_FAILURES_FILE = "resume-failures.json";
export const MAX_UNPROVEN_RESUME_FAILURES = 3;
/** M-5996: this agent's stored conversation could not be resumed in as many starts as are tried without a person. */
export function resumeHeldFor(instanceDir: string): boolean {
  try {
    const seen = JSON.parse(readFileSync(join(instanceDir, RESUME_FAILURES_FILE), "utf-8")) as { sessionId?: unknown; count?: unknown } | null;
    if (!seen || !Number.isInteger(seen.count) || (seen.count as number) < MAX_UNPROVEN_RESUME_FAILURES) return false;
    let id = ""; try { id = readFileSync(join(instanceDir, "session-id"), "utf-8").trim(); } catch { /* none */ }
    return seen.sessionId === id;
  } catch { return false; }
}
