/**
 * M-5961: which account a Claude agent's conversation is under, so that a start on another one can take it along first.
 *
 * Each account is its own config folder, and Claude looks for a conversation only in the one it starts with. A switch on a
 * running agent carries the conversation (switchConversation); one made while the agent was paused or stopped, or while
 * AgEnD was off, had nobody to do it: the next start found nothing and began a new conversation. Now every start asks here.
 */
import { lstatSync, readdirSync, readFileSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { startsFresh, type CrashState } from "./crash-state.js";
import { lastTurnAt } from "./backend/claude-carry.js";
import { claudeConfigDirFor, claudeProjectKey } from "./backend/claude-code.js";
import { credentialProfileHome, isCredentialProfileName, isSharedCredentialProfile } from "./backend/credential-profile.js";

export interface ClaudeLastAccount {
  /** null: the shared login. */
  profile: string | null;
  workingDirectory: string;
  /** A conversation that could not be taken along: where it still is. `said`: the agent's chat has been told. `over`: a new one has begun since. */
  leftBehind?: { sessionId: string; profiles: Array<string | null>; at: string; said?: true; over?: true };
}
/** `ambiguous`: it is under more than one other account, and which copy is the latest can't be told. */
export type ClaudeCarrySource = { sessionId: string; from: string | null; ambiguous?: undefined } | { sessionId: string; ambiguous: Array<string | null> };
const FILE = "claude-last-account.json", SESSION_ID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const small = (path: string): string | null => { try { const st = lstatSync(path); return st.isFile() && st.size <= 16_384 ? readFileSync(path, "utf8") : null; } catch { return null; } };

const isAccount = (v: unknown): v is string | null => v === null || typeof v === "string" && isCredentialProfileName(v) && !isSharedCredentialProfile(v);
export function readClaudeLastAccount(instanceDir: string): ClaudeLastAccount | null {
  try {
    const v = JSON.parse(small(join(instanceDir, FILE)) ?? "null") as ClaudeLastAccount | null;
    if (!v || !isAccount(v.profile) || typeof v.workingDirectory !== "string" || !v.workingDirectory) return null;
    const l = v.leftBehind as ClaudeLastAccount["leftBehind"] | null, ok = !!l && typeof l.sessionId === "string" && SESSION_ID.test(l.sessionId) && typeof l.at === "string"
      && Array.isArray(l.profiles) && l.profiles.length > 0 && l.profiles.every(isAccount);
    return { profile: v.profile, workingDirectory: v.workingDirectory, ...(ok ? { leftBehind: { sessionId: l.sessionId, profiles: l.profiles, at: l.at, ...(l.said === true ? { said: true as const } : {}), ...(l.over === true ? { over: true as const } : {}) } } : {}) };
  } catch { return null; }
}
export function writeClaudeLastAccount(instanceDir: string, value: ClaudeLastAccount): void {
  const path = join(instanceDir, FILE), tmp = `${path}.${randomUUID()}`;
  try { writeFileSync(tmp, JSON.stringify(value), { mode: 0o600, flag: "wx" }); renameSync(tmp, path); }
  catch (err) { try { unlinkSync(tmp); } catch { /* not made */ } throw err; }
}
/** The conversation this agent last had, by its id; null when it has none on record. */
export function claudeSessionOf(instanceDir: string): string | null {
  const id = small(join(instanceDir, "session-id"))?.trim() ?? "";
  return SESSION_ID.test(id) ? id : null;
}
/** A start that will not resume (a fresh start was asked for, or the session is broken) has nothing to take along. */
export function startsWithoutResume(instanceDir: string): boolean {
  try { return startsFresh(JSON.parse(small(join(instanceDir, "crash-state.json")) ?? "null") as CrashState | null); } catch { return false; }
}
/**
 * What a conversation that stayed behind means for a start on `to`. The mark for a fresh start is used up as the agent's
 * process begins, so a start that then fails leaves nothing but the record: until a new conversation has begun, the next
 * start is still to begin one ("fresh"), never to go on with an older copy it finds. Back on an account that has it, it
 * goes on there ("home").
 */
export function leftBehindAtStart(instanceDir: string, to: string | null, workingDirectory: string): "home" | "fresh" | null {
  const last = readClaudeLastAccount(instanceDir), left = last?.leftBehind;
  if (!left || left.over || last.workingDirectory !== workingDirectory || claudeSessionOf(instanceDir) !== left.sessionId) return null;
  return left.profiles.includes(to) ? "home" : last.profile === to ? "fresh" : null;
}
export function claudeTranscriptIn(dataDir: string, profile: string | null, workingDirectory: string, sessionId: string): string | null {
  const path = join(claudeConfigDirFor(profile ? credentialProfileHome(dataDir, "claude-code", profile) : null), "projects", claudeProjectKey(workingDirectory), `${sessionId}.jsonl`);
  try { return lstatSync(path).isFile() ? path : null; } catch { return null; }
}

/**
 * The account to take the conversation from before a start on `to`; null: nothing to do. What the last start or switch
 * recorded decides. Without a record (an agent last started before this existed) exactly this conversation, by its id and
 * folder, is looked for: not under `to`, but under another account. An earlier switch leaves an older copy in the account
 * it left, so of several the one with the latest turn is it; where that can't be told, the answer says so.
 */
export async function claudeAccountToCarryFrom(o: { dataDir: string; instanceDir: string; to: string | null; workingDirectory: string }): Promise<ClaudeCarrySource | null> {
  const sessionId = claudeSessionOf(o.instanceDir);
  if (!sessionId || !o.workingDirectory.trim() || startsWithoutResume(o.instanceDir)) return null;
  const has = (profile: string | null) => claudeTranscriptIn(o.dataDir, profile, o.workingDirectory, sessionId);
  const last = readClaudeLastAccount(o.instanceDir);
  // Another folder is another conversation, whatever the account.
  if (last) {
    if (last.workingDirectory !== o.workingDirectory || last.profile === o.to) return null;
    // It never got to the recorded account: it is still where it stayed, and a copy found there is an older one.
    const left = last.leftBehind, at = left && !left.over && left.sessionId === sessionId ? left.profiles.filter((p) => p !== o.to && has(p)) : has(last.profile) ? [last.profile] : [];
    return at.length > 1 ? { ambiguous: at, sessionId } : at.length ? { from: at[0]!, sessionId } : null;
  }
  if (has(o.to)) return null;
  let names: string[] = [];
  try { names = readdirSync(join(o.dataDir, "credential-profiles", "claude-code"), { withFileTypes: true }).filter((e) => e.isDirectory() && isCredentialProfileName(e.name) && !isSharedCredentialProfile(e.name)).map((e) => e.name); } catch { /* no accounts of its own */ }
  const found = new Map<string, { from: string | null; at: number | null; size: number }>();
  for (const profile of [null, ...names]) {
    if (profile === o.to) continue;
    let path: string | null = null;
    try { path = has(profile); } catch { /* not a usable name */ }
    if (path) try { const real = realpathSync(path); if (!found.has(real)) found.set(real, { from: profile, at: await lastTurnAt(path), size: statSync(path).size }); } catch { /* gone meanwhile */ }
  }
  const copies = [...found.values()].sort((a, b) => (b.at ?? 0) - (a.at ?? 0) || b.size - a.size), latest = copies[0];
  // The same last turn: copies of one state, of which the longer has the later bookkeeping lines.
  if (!latest) return null;
  return copies.length === 1 || copies.every((c) => c.at !== null) ? { from: latest.from, sessionId } : { ambiguous: copies.map((c) => c.from), sessionId };
}
