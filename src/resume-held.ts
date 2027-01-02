import { existsSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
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

/**
 * M-5996: the CLI said that the stored conversation does not exist, and nobody has been told yet. Told once a new one really runs,
 * so it is kept in the instance's folder: the start that follows can fail, or AgEnD can end before it.
 */
const GONE_FILE = "conversation-gone";
export function noteConversationGone(instanceDir: string): void { writeFileSync(join(instanceDir, GONE_FILE), ""); }
/** Still to be told: a fresh start that follows wasn't asked for by anybody. */
export const conversationGoneNoted = (instanceDir: string): boolean => existsSync(join(instanceDir, GONE_FILE));
/** Whether there is something to tell; it is told now. */
export function takeConversationGone(instanceDir: string): boolean {
  const path = join(instanceDir, GONE_FILE);
  if (!existsSync(path)) return false;
  try { unlinkSync(path); } catch { /* told again rather than never */ }
  return true;
}
