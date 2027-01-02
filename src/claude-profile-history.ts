import { lstatSync, mkdirSync, readFileSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { z } from "zod";
import { atomicWriteFileSync } from "./atomic-write.js";
import { isConversationId, type ConversationRecord, type StatusLine } from "./claude-conversation.js";
import { isCredentialProfileName, isSharedCredentialProfile } from "./backend/credential-profile.js";

// Append only transitions. Each next boundary closes its predecessor, so a return to A never
// overwrites A's first interval. Times are confirmations, never inferred from copied mtimes.
const transition = z.strictObject({
  profile: z.string().refine(isCredentialProfileName).refine(p => !isSharedCredentialProfile(p)).nullable(),
  from: z.number().int().nonnegative(),
  launch: z.string().refine(isConversationId),
});
type Transition = z.infer<typeof transition>;

function historyPath(dir: string, session: string, create: boolean) {
  if (!isConversationId(session)) throw new Error("Invalid session");
  const root = resolve(dir, "claude-profile-history");
  if (create) mkdirSync(root, { recursive: true, mode: 0o700 });
  if (realpathSync(root) !== root) throw new Error("Invalid history directory");
  return join(root, session + ".json");
}

function load(path: string): Transition[] {
  const st = lstatSync(path, { throwIfNoEntry: false });
  if (!st) return [];
  if (!st.isFile() || st.nlink !== 1 || st.size > 4 * 1024 * 1024) throw new Error("Invalid history");
  return transition.array().parse(JSON.parse(readFileSync(path, "utf8")));
}

export function claudeProfileSpans(dir: string, session: string) {
  const history = load(historyPath(dir, session, false));
  return history.map((event, i) => ({ ...event, to: history[i + 1]?.from ?? null }));
}

/** The daemon checkpoints its own launch. A launch intent, stale status or failed resume
 * cannot establish which profile actually ran this conversation. Failure leaves resume alone. */
export function recordClaudeProfile(dir: string, record: ConversationRecord, status: StatusLine | null, at = Date.now()): boolean {
  const l = record.launch;
  if (!l || l.switched || status?.launch !== l.launch || status.id !== l.id ||
      record.next !== "resume" || record.own?.id !== l.id || record.own.folder !== l.folder || record.own.account !== l.account) return false;
  try {
    const path = historyPath(dir, l.id, true);
    const history = load(path);
    const last = history.at(-1);
    if (last?.profile === l.account) return true;
    if (history.some(e => e.launch === l.launch)) return false;
    history.push(transition.parse({ profile: l.account, from: Math.max(at, last?.from ?? 0), launch: l.launch }));
    atomicWriteFileSync(path, JSON.stringify(history), { mode: 0o600 });
    return true;
  } catch { return false; }
}
