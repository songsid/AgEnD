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
import { claudeConfigDirFor, claudeProjectKey, claudeSessionResumable } from "./backend/claude-code.js";
import { credentialProfileHome, isCredentialProfileName, isSharedCredentialProfile } from "./backend/credential-profile.js";

export interface ClaudeLastAccount {
  /** null: the shared login. */
  profile: string | null;
  workingDirectory: string;
  /** A conversation that was not taken along: where it still is (none: gone). `said`: the agent's chat has been told, or needn't be. `over`: a new one has begun since.
   *  `seen`: the size of what was already under the account of that start (null: nothing), by conversation id. */
  leftBehind?: { sessionId: string; profiles: Array<string | null>; at: string; said?: true; over?: true; seen?: Record<string, number | null> };
}
const FILE = "claude-last-account.json", SESSION_ID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const small = (path: string): string | null => { try { const st = lstatSync(path); return st.isFile() && st.size <= 16_384 ? readFileSync(path, "utf8") : null; } catch { return null; } };

const isAccount = (v: unknown): v is string | null => v === null || typeof v === "string" && isCredentialProfileName(v) && !isSharedCredentialProfile(v);
const isSeen = (v: unknown): v is Record<string, number | null> => !!v && typeof v === "object" && !Array.isArray(v) && Object.entries(v).every(([id, size]) => SESSION_ID.test(id) && (size === null || typeof size === "number"));
export function readClaudeLastAccount(instanceDir: string): ClaudeLastAccount | null {
  try {
    const v = JSON.parse(small(join(instanceDir, FILE)) ?? "null") as ClaudeLastAccount | null;
    if (!v || !isAccount(v.profile) || typeof v.workingDirectory !== "string" || !v.workingDirectory) return null;
    const l = v.leftBehind as ClaudeLastAccount["leftBehind"] | null, ok = !!l && typeof l.sessionId === "string" && SESSION_ID.test(l.sessionId) && typeof l.at === "string"
      && Array.isArray(l.profiles) && l.profiles.every(isAccount);
    return { profile: v.profile, workingDirectory: v.workingDirectory, ...(ok ? { leftBehind: { sessionId: l.sessionId, profiles: l.profiles, at: l.at, ...(l.said === true ? { said: true as const } : {}), ...(l.over === true ? { over: true as const } : {}), ...(isSeen(l.seen) ? { seen: l.seen } : {}) } } : {}) };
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
export function claudeTranscriptIn(dataDir: string, profile: string | null, workingDirectory: string, sessionId: string): string | null {
  const path = join(claudeConfigDirFor(profile ? credentialProfileHome(dataDir, "claude-code", profile) : null), "projects", claudeProjectKey(workingDirectory), `${sessionId}.jsonl`);
  try { return lstatSync(path).isFile() ? path : null; } catch { return null; }
}

/**
 * Whether the next launch under `configDir` must begin a new conversation, because the last one stayed behind and none has
 * begun since: whatever that account's folder holds is an older copy, or another old conversation. Asked where the launch
 * is built, so it holds for a start, a wake, a respawn and a repair alike. A conversation has begun once it holds a
 * person's turn and was not there before, or has grown since: another one, or the same one opened again by a person. A file
 * with only a title is none, and file dates say nothing: a copy is dated ahead on purpose (carryClaudeConversation).
 */
export function awaitsNewConversation(instanceDir: string, configDir: string, workingDirectory: string): boolean {
  return conversationSince(instanceDir, configDir, workingDirectory) === "none";
}
/** The same for a launch that may resume: "none" yet, the one that has begun since (exactly it, not the folder's newest by date), or null: nothing stayed behind. */
export function conversationSince(instanceDir: string, configDir: string, workingDirectory: string): "none" | { sessionId: string } | null {
  const last = readClaudeLastAccount(instanceDir), left = last?.leftBehind;
  if (!left || last.workingDirectory !== workingDirectory) return null;
  const sessionId = conversationBegun(instanceDir, configDir, workingDirectory, left);
  return sessionId ? { sessionId } : left.over ? null : "none";
}
/** The agent's present conversation by name: from the last checkpoint, and from Claude's own status line when AgEnD ended before it could keep one. */
function namedConversations(instanceDir: string): string[] {
  let shown: unknown = null;
  try { shown = (JSON.parse(small(join(instanceDir, "statusline.json")) ?? "null") as { session_id?: unknown } | null)?.session_id; } catch { /* none */ }
  return [claudeSessionOf(instanceDir), shown].filter((id): id is string => typeof id === "string" && SESSION_ID.test(id));
}
function sizeUnder(configDir: string, workingDirectory: string, id: string): number | null {
  try { const st = lstatSync(join(configDir, "projects", claudeProjectKey(workingDirectory), `${id}.jsonl`)); return st.isFile() ? st.size : null; } catch { return null; }
}
/** What is under this account as a conversation stays behind: none of it is the new one. */
export function seenUnder(instanceDir: string, configDir: string, workingDirectory: string, sessionId: string): Record<string, number | null> {
  return Object.fromEntries([sessionId, ...namedConversations(instanceDir)].map((id) => [id, sizeUnder(configDir, workingDirectory, id)]));
}
function conversationBegun(instanceDir: string, configDir: string, workingDirectory: string, left: LeftBehind): string | null {
  for (const id of namedConversations(instanceDir)) {
    const size = sizeUnder(configDir, workingDirectory, id);
    if (size === null || id === left.sessionId && !left.seen) continue;
    if (left.seen && Object.hasOwn(left.seen, id) && left.seen[id] === size) continue;
    if (claudeSessionResumable(join(configDir, "projects", claudeProjectKey(workingDirectory), `${id}.jsonl`))) return id;
  }
  return null;
}

/** This fresh start is AgEnD's own, because a conversation could not be taken along; a person's request keeps its own reason. */
export const LEFT_BEHIND_MARK = "conversation_left_behind";
type LeftBehind = NonNullable<ClaudeLastAccount["leftBehind"]>;
/**
 * What a start on one account does about the agent's present conversation. Two rules: an older copy, or another old
 * conversation of the folder, is never resumed in its place; and what is not taken along is said (`left`, unless `said`).
 *  - as-is: the account hasn't changed (or nothing is known that says so): start as ever.
 *  - carry: it is under `from`: copy it, then resume it.
 *  - here:  it is already under this account, as it should be: resume exactly it.
 *  - anew:  begin a new one, on every start until there is one. `asked`: a person's own fresh start does it.
 */
export type ClaudeStartPlan = { kind: "as-is" } | { kind: "carry"; from: string | null; sessionId: string } | { kind: "here"; sessionId: string } | { kind: "anew"; left: LeftBehind; asked: boolean };

export async function planClaudeStart(o: { dataDir: string; instanceDir: string; to: string | null; workingDirectory: string }): Promise<ClaudeStartPlan> {
  const last = readClaudeLastAccount(o.instanceDir), asIs = { kind: "as-is" } as const, stayed = last?.leftBehind && !last.leftBehind.over ? last.leftBehind : null;
  const begun = stayed && conversationBegun(o.instanceDir, claudeConfigDirFor(last!.profile ? credentialProfileHome(o.dataDir, "claude-code", last!.profile) : null), last!.workingDirectory, stayed);
  // While a new one is awaited it is the one left behind that counts, not an id left on disk by a CLI nobody spoke to.
  const left = begun ? null : stayed, sessionId = begun || left?.sessionId || claudeSessionOf(o.instanceDir);
  if (!sessionId || !o.workingDirectory.trim()) return asIs;
  const has = (profile: string | null) => { try { return claudeTranscriptIn(o.dataDir, profile, o.workingDirectory, sessionId); } catch { return null; } };
  let mark: CrashState | null = null;
  try { mark = JSON.parse(small(join(o.instanceDir, "crash-state.json")) ?? "null") as CrashState | null; } catch { /* none */ }
  const asked = startsFresh(mark) && mark?.reason !== LEFT_BEHIND_MARK;
  const anew = (profiles: Array<string | null>, more: Partial<LeftBehind> = {}) => ({ kind: "anew" as const, asked, left: { sessionId, profiles, at: new Date().toISOString(), ...more } });
  if (!last) {
    const plan = await firstRecord();
    return !asked || plan.kind === "as-is" ? plan : anew(plan.kind === "carry" ? [plan.from] : plan.kind === "anew" ? plan.left.profiles : [], { said: true });
  }
  if (last.workingDirectory !== o.workingDirectory) return asIs;   // another folder is another conversation
  if (last.profile === o.to) return left ? { kind: "anew", asked, left } : asIs;
  // The account has changed. It is where it stayed if it was left behind, else where the agent last ran.
  const where = left ? left.profiles : [last.profile], there = where.filter(has), said = left?.said ? { said: true as const } : {};
  // Only a place that is known to hold the latest is ever on record as a source: several stay several, even if one of them goes.
  if (asked) return anew(where.length > 1 ? where : there, { said: true });
  if (where.length > 1) return anew(where, said);
  if (!there.length) return anew([], has(o.to) ? said : { said: true });   // gone from there; a copy here is an older one, or can't be told from it
  return there[0] === o.to ? { kind: "here", sessionId } : { kind: "carry", from: there[0]!, sessionId };

  /**
   * An agent last started before this record existed. Exactly this conversation, by its id and folder, is looked for under
   * every account. An earlier switch leaves an older copy in the account it left, so the one with the latest turn is it.
   */
  async function firstRecord(): Promise<ClaudeStartPlan> {
    let names: string[] = [];
    try { names = readdirSync(join(o.dataDir, "credential-profiles", "claude-code"), { withFileTypes: true }).filter((e) => e.isDirectory() && isCredentialProfileName(e.name) && !isSharedCredentialProfile(e.name)).map((e) => e.name); } catch { /* none of its own */ }
    const found = new Map<string, { profile: string | null; at: number | null; size: number; mtime: number }>();
    for (const profile of [o.to, ...[null, ...names].filter((n) => n !== o.to)]) {
      const path = has(profile);
      if (path) try { const real = realpathSync(path), st = statSync(path); if (!found.has(real)) found.set(real, { profile, at: await lastTurnAt(path), size: st.size, mtime: st.mtimeMs }); } catch { /* gone meanwhile */ }
    }
    const copies = [...found.values()], here = copies.find((c) => c.profile === o.to);
    if (!copies.length || copies.length === 1 && here) return asIs;
    if (copies.length > 1 && copies.some((c) => c.at === null))
      // Which is latest can't be read from them. The one here, if it was also written last, is the ordinary case: no switch.
      return here && copies.every((c) => c === here || c.mtime < here.mtime) ? asIs : anew(copies.map((c) => c.profile));
    // The same last turn: copies of one state; the one here is as good, else the longer has the later bookkeeping lines.
    const latest = copies.sort((a, b) => b.at! - a.at! || Number(b === here) - Number(a === here) || b.size - a.size)[0]!;
    return latest === here ? asIs : { kind: "carry", from: latest.profile, sessionId: sessionId! };
  }
}
