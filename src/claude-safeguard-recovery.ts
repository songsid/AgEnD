import {
  closeSync,
  constants,
  fsyncSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { open as openAsync } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { claudeSafeguardError, type ClaudeSafeguardError } from "./claude-safeguards.js";
import { isClaudeMainRecord, normalizeClaudeModel, parseClaudeModelRecord } from "./claude-model-observation.js";
import { settleEndedIdleWork } from "./background-work-ended.js";

export interface SafeguardHold extends ClaudeSafeguardError {
  paneOnly?: true;
  retryHash?: string;
  backup?: string;
}

export type SafeguardRefusalCode =
  | "transcript_changed"
  | "undo_changed"
  | "no_prior_turn"
  | "compacted_after_flag"
  | "missing_boundary"
  | "agent_busy"
  | "stale_plan"
  | "trim_restart_failed"
  | "undo_restart_failed"
  | "failed";

export class SafeguardRefusalError extends Error {
  constructor(readonly code: SafeguardRefusalCode, message?: string) {
    super(message ?? code);
    this.name = "SafeguardRefusalError";
  }
}

export const SAFEGUARD_BACKUP_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
export const SAFEGUARD_UNDO_MAX_AGE_MS = 24 * 60 * 60 * 1000;
export const SAFEGUARD_BACKUP_MAX_COUNT = 5;
export const SAFEGUARD_MAX_FILE_BYTES = 128 * 1024 * 1024;
export const SAFEGUARD_MAX_LINE_BYTES = 16 * 1024 * 1024;
export const SAFEGUARD_EXIT_APPEND_MAX_BYTES = 64 * 1024;
export const SAFEGUARD_EXIT_APPEND_MAX_LINES = 32;
export const SAFEGUARD_UNDO_TRAILING_MAX_BYTES = 256 * 1024;
export const SAFEGUARD_UNDO_TRAILING_MAX_LINES = 64;
export const SAFEGUARD_UNDO_MAX_SNAPSHOTS = 2;
export const SAFEGUARD_UNDO_MAX_API_REQUESTS = 8;
export const SAFEGUARD_STOPPED_TIMEOUT_MS = 15_000;
const STREAM_CHUNK_BYTES = 256 * 1024;
const STREAM_YIELD_MS = 4;

/** Owed-work stores: non-empty presence refuses trim/undo BEFORE stop; never silently cleared. */
export const SAFEGUARD_OWED_WORK_FILES = [
  "in-flight-turn.json",
  "hub-answer-turn.json",
  "hub-notification-turn.json",
] as const;

/** Stale restart-time stores cleared ONLY after atomic renameSync + dir fsync succeed (shared by trim & undo). */
export const SAFEGUARD_STALE_RESTART_FILES = [
  "claude-model-observation.json",
  "rotation-state.json",
  "transcript-offset",
  "crash-state.json",
  "background-work-ended.json",
] as const;

const ALLOWED_EXIT_TYPES = new Set([
  "cost-state",
  "last-prompt",
  "mode",
  "permission-mode",
  "api-request-route",
  "atis-latch",
]);

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const sha256Re = /^[a-f0-9]{64}$/;
export const SAFEGUARD_BACKUP_NAME_RE =
  /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\.jsonl$/i;
const LAST_TRIM_FILE = "last-trim.json";
const BACKUPS_DIR = "safeguard-backups";

const holdFile = (dir: string) => join(dir, "claude-safeguard-stop.json");
export const promptDigest = (wire: string) => createHash("sha256").update(wire).digest("hex");

function fsyncDir(dir: string): void {
  let fd: number | undefined;
  try {
    fd = openSync(dir, constants.O_RDONLY);
    fsyncSync(fd);
  } catch {
    /* Some filesystems disallow directory fsync; best effort. */
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

function writePrivate(path: string, data: string | Buffer): void {
  const fd = openSync(path, "wx", 0o600);
  try { writeFileSync(fd, data); fsyncSync(fd); } finally { closeSync(fd); }
}

function ensurePrivateBackupDir(dir: string): string {
  const folder = join(dir, BACKUPS_DIR);
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const stat = lstatSync(folder);
  if (!stat.isDirectory() || realpathSync(folder) !== join(realpathSync(dir), BACKUPS_DIR)) {
    throw new SafeguardRefusalError("failed", "Unsafe backup folder");
  }
  return folder;
}

function unlinkQuiet(path: string): void {
  try { unlinkSync(path); } catch { /* already gone */ }
}

export function hasSafeguardOwedWork(dir: string): boolean {
  for (const name of SAFEGUARD_OWED_WORK_FILES) {
    const path = join(dir, name);
    try {
      const stat = lstatSync(path);
      if (!stat.isFile()) return true; // Fail closed on unexpected non-file
      if (stat.size > 0) return true;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") continue;
      return true; // Fail closed on unreadable owed-work store
    }
  }
  return false;
}

/**
 * Shared post-rename restart-store cleanup (Fable Condition #6 & #7).
 * Call ONLY after renameSync + fsyncDir succeed; deletes transcript-offset (never writes 0).
 */
export function clearSafeguardRestartStores(dir: string): void {
  for (const name of SAFEGUARD_STALE_RESTART_FILES) {
    if (name === "background-work-ended.json") {
      try { settleEndedIdleWork(dir); } catch { unlinkQuiet(join(dir, name)); }
      continue;
    }
    unlinkQuiet(join(dir, name));
  }
}

export function saveSafeguardHold(dir: string, hold: SafeguardHold | null): void {
  const path = holdFile(dir);
  if (!hold) { unlinkSync(path); return; }
  const tmp = path + "." + randomUUID();
  writePrivate(tmp, JSON.stringify(hold));
  renameSync(tmp, path);
  fsyncDir(dir);
}

export function readSafeguardHold(dir: string): SafeguardHold | null {
  const path = holdFile(dir);
  try {
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.size > 8192) throw Error("Invalid safeguard state");
    const h = JSON.parse(readFileSync(path, "utf8"));
    if (typeof h.id !== "string" || typeof h.session !== "string" || typeof h.model !== "string" ||
        !Number.isFinite(h.since) || !uuid.test(h.session) || !uuid.test(h.id)) throw Error("Invalid safeguard state");
    return h;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
}

export interface SafeguardLastTrim {
  v: 1;
  undoId: string;
  sessionId: string;
  profile: string | null;
  switchId: string;
  originalModel: string;
  servedModel: string;
  /** Checked filename under safeguard-backups/, NEVER a path. */
  backupName: string;
  backupSize: number;
  backupSha256: string;
  cutSize: number;
  cutSha256: string;
  noteHash: string;
  createdAt: number;
}

function parseLastTrim(raw: unknown): SafeguardLastTrim | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (r.v !== 1 || typeof r.undoId !== "string" || !uuid.test(r.undoId)) return null;
  if (typeof r.sessionId !== "string" || !uuid.test(r.sessionId)) return null;
  if (r.profile !== null && (typeof r.profile !== "string" || !r.profile || r.profile.length > 128)) return null;
  if (typeof r.switchId !== "string" || !r.switchId || r.switchId.length > 300) return null;
  if (typeof r.originalModel !== "string" || !r.originalModel || r.originalModel.length > 120) return null;
  if (typeof r.servedModel !== "string" || !r.servedModel || r.servedModel.length > 120) return null;
  if (typeof r.backupName !== "string" || !SAFEGUARD_BACKUP_NAME_RE.test(r.backupName)) return null;
  if (typeof r.backupSize !== "number" || !Number.isSafeInteger(r.backupSize) || r.backupSize <= 0 || r.backupSize > SAFEGUARD_MAX_FILE_BYTES) return null;
  if (typeof r.backupSha256 !== "string" || !sha256Re.test(r.backupSha256)) return null;
  if (typeof r.cutSize !== "number" || !Number.isSafeInteger(r.cutSize) || r.cutSize <= 0 || r.cutSize > SAFEGUARD_MAX_FILE_BYTES) return null;
  if (typeof r.cutSha256 !== "string" || !sha256Re.test(r.cutSha256)) return null;
  if (typeof r.noteHash !== "string" || !sha256Re.test(r.noteHash)) return null;
  if (typeof r.createdAt !== "number" || !Number.isFinite(r.createdAt) || r.createdAt <= 0) return null;
  return {
    v: 1,
    undoId: r.undoId,
    sessionId: r.sessionId,
    profile: r.profile,
    switchId: r.switchId,
    originalModel: r.originalModel,
    servedModel: r.servedModel,
    backupName: r.backupName,
    backupSize: r.backupSize,
    backupSha256: r.backupSha256,
    cutSize: r.cutSize,
    cutSha256: r.cutSha256,
    noteHash: r.noteHash,
    createdAt: r.createdAt,
  };
}

export function readLastSafeguardTrim(dir: string, now = Date.now()): SafeguardLastTrim | null {
  const folder = join(dir, BACKUPS_DIR);
  const path = join(folder, LAST_TRIM_FILE);
  let fd: number | undefined;
  try {
    if (realpathSync(folder) !== join(realpathSync(dir), BACKUPS_DIR)) return null;
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > 8192) return null;
    const parsed = parseLastTrim(JSON.parse(readFileSync(fd, "utf8")));
    if (!parsed) return null;
    if (now - parsed.createdAt > SAFEGUARD_UNDO_MAX_AGE_MS || parsed.createdAt > now + 60_000) return null;
    return parsed;
  } catch {
    return null;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

export function writeLastSafeguardTrim(dir: string, record: SafeguardLastTrim | null): void {
  const folder = ensurePrivateBackupDir(dir);
  const path = join(folder, LAST_TRIM_FILE);
  if (!record) {
    unlinkQuiet(path);
    fsyncDir(folder);
    return;
  }
  if (!SAFEGUARD_BACKUP_NAME_RE.test(record.backupName)) {
    throw new SafeguardRefusalError("failed", "Invalid backup filename");
  }
  const tmp = path + "." + randomUUID();
  writePrivate(tmp, JSON.stringify(record));
  try {
    renameSync(tmp, path);
    fsyncDir(folder);
  } catch (err) {
    unlinkQuiet(tmp);
    throw err;
  }
}

/**
 * Enforce both the 7-day age limit and the 5-file count cap on <instanceDir>/safeguard-backups/.
 * Only an active unexpired (<24h) undo target (or an explicitly protected just-written backup)
 * is exempt from expiry — never keeps an immortal newest backup past 7 days (Fable Condition #3).
 */
export function sweepSafeguardBackups(
  dir: string,
  opts: { now?: number; protectName?: string } = {},
): { removed: number } {
  const now = opts.now ?? Date.now();
  const folder = join(dir, BACKUPS_DIR);
  let removed = 0;
  try {
    const dirStat = lstatSync(folder);
    if (!dirStat.isDirectory() || realpathSync(folder) !== join(realpathSync(dir), BACKUPS_DIR)) return { removed: 0 };
  } catch {
    return { removed: 0 };
  }

  // Prune expired last-trim.json (>24h)
  let exemptUndoName: string | null = null;
  const lastTrimPath = join(folder, LAST_TRIM_FILE);
  try {
    const st = lstatSync(lastTrimPath);
    if (st.isFile() && st.nlink === 1 && st.size <= 8192) {
      const parsed = parseLastTrim(JSON.parse(readFileSync(lastTrimPath, "utf8")));
      if (!parsed || now - parsed.createdAt > SAFEGUARD_UNDO_MAX_AGE_MS) {
        unlinkQuiet(lastTrimPath);
      } else {
        exemptUndoName = parsed.backupName;
      }
    }
  } catch { /* absent or unreadable */ }

  const exempt = new Set<string>();
  if (exemptUndoName) exempt.add(exemptUndoName);
  if (opts.protectName && SAFEGUARD_BACKUP_NAME_RE.test(opts.protectName)) exempt.add(opts.protectName);

  const kept: Array<{ name: string; path: string; time: number }> = [];
  for (const name of readdirSync(folder)) {
    if (!SAFEGUARD_BACKUP_NAME_RE.test(name)) continue;
    const path = join(folder, name);
    let stat;
    try { stat = lstatSync(path); } catch { continue; }
    if (!stat.isFile() || stat.nlink !== 1) continue;
    if (!exempt.has(name) && now - stat.mtimeMs > SAFEGUARD_BACKUP_MAX_AGE_MS) {
      unlinkQuiet(path);
      removed++;
      continue;
    }
    kept.push({ name, path, time: stat.mtimeMs });
  }
  kept.sort((a, b) => b.time - a.time || b.name.localeCompare(a.name));
  // Always retain exempt entries within the 5-file cap, dropping oldest non-exempt first.
  const survivors = new Set<string>(kept.filter(e => exempt.has(e.name)).map(e => e.name));
  for (const entry of kept) {
    if (survivors.has(entry.name)) continue;
    if (survivors.size < SAFEGUARD_BACKUP_MAX_COUNT) survivors.add(entry.name);
    else {
      unlinkQuiet(entry.path);
      removed++;
    }
  }
  if (removed > 0) fsyncDir(folder);
  return { removed };
}

export function sweepAllSafeguardBackups(instancesRoot: string, now = Date.now()): { removed: number } {
  let total = 0;
  try {
    const entries = readdirSync(instancesRoot, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      total += sweepSafeguardBackups(join(instancesRoot, entry.name), { now }).removed;
    }
  } catch { /* instances dir may not exist yet */ }
  return { removed: total };
}

// ── #6089 terminal-stop recovery (retained, upgraded to use 7-day + 5-count sweep & fsyncDir) ──

// Resolve only the launch's local project and session. Never use a client-supplied
// path or use a pane observation to locate the message to remove.
export function inspectSafeguardTurn(root: string, path: string, hold: SafeguardHold) {
  if (hold.paneOnly || !uuid.test(hold.session) || !hold.parent || hold.backup ||
      resolve(path) !== join(resolve(root), hold.session + ".jsonl") || realpathSync(path) !== resolve(path)) {
    throw Error("Unbound Claude transcript");
  }
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > SAFEGUARD_MAX_FILE_BYTES) throw Error("Unsafe transcript");
    const bytes = readFileSync(fd);
    if (bytes.length !== stat.size || bytes.at(-1) !== 10) throw Error("Incomplete transcript");
    let boundary = -1, promptId = "", promptText = "", linked = false, terminal = false;
    for (let start = 0; start < bytes.length;) {
      const end = bytes.indexOf(10, start);
      const row = JSON.parse(bytes.toString("utf8", start, end));
      if (row.sessionId && row.sessionId !== hold.session) throw Error("Changed session");
      if (isClaudeMainRecord(row) && row.type === "user" && row.message?.role === "user" &&
          (typeof row.message.content === "string" || row.message.content?.some?.((b: any) => b?.type === "text" || b?.type === "image"))) {
        if (terminal || linked) throw Error("Later input");
        boundary = start;
        promptId = row.uuid;
        const content = row.message.content;
        promptText = typeof content === "string" ? content : content.length === 1 && content[0].type === "text" ? content[0].text : "";
      }
      if (row.uuid === hold.parent && row.type === "system" && row.subtype === "model_refusal_no_fallback" &&
          isClaudeMainRecord(row) && row.refusedUserMessageUuid === promptId && uuid.test(promptId)) linked = true;
      if (terminal && row.type === "assistant") throw Error("Later reply");
      if (row.uuid === hold.id) {
        const error = claudeSafeguardError(row);
        if (!linked || !error || error.parent !== hold.parent || error.session !== hold.session) throw Error("Changed refusal");
        terminal = true;
      }
      start = end + 1;
    }
    if (!terminal || boundary < 0) throw Error("Missing refusal boundary");
    return { bytes, boundary, root, path, promptText, dev: stat.dev, ino: stat.ino };
  } finally { closeSync(fd); }
}

type SafeguardTurn = ReturnType<typeof inspectSafeguardTurn>;

// Claude Code 2.1.358 flushes usage on exit. Preserve that final accounting
// in the backup, but never accept a replaced file or a changed conversation.
export function stoppedSafeguardTurn(dir: string, before: SafeguardTurn, hold: SafeguardHold): SafeguardTurn {
  const saved = readSafeguardHold(dir);
  if (!saved || saved.id !== hold.id || saved.session !== hold.session || saved.parent !== hold.parent ||
      saved.backup || saved.paneOnly || saved.retryHash !== hold.retryHash) throw Error("Stale safeguard action");
  const after = inspectSafeguardTurn(before.root, before.path, saved);
  if (after.dev !== before.dev || after.ino !== before.ino || after.boundary !== before.boundary ||
      !after.bytes.subarray(0, before.bytes.length).equals(before.bytes)) throw Error("Changed transcript");
  for (let start = before.bytes.length; start < after.bytes.length;) {
    const end = after.bytes.indexOf(10, start);
    const row = JSON.parse(after.bytes.toString("utf8", start, end));
    if (row.type !== "cost-state" || row.sessionId !== saved.session || !Number.isFinite(row.totalDuration) ||
        row.message || row.uuid) throw Error("Unexpected transcript append");
    start = end + 1;
  }
  return after;
}

export function cutSafeguardTurn(dir: string, before: SafeguardTurn, hold: SafeguardHold): string {
  const { path, bytes, boundary } = stoppedSafeguardTurn(dir, before, hold);
  const folder = ensurePrivateBackupDir(dir);
  const backupName = hold.session + "-" + randomUUID() + ".jsonl";
  const backup = join(folder, backupName);
  writePrivate(backup, bytes);
  if (!readFileSync(backup).equals(bytes)) throw Error("Backup verification failed");
  const tmp = path + "." + randomUUID();
  writePrivate(tmp, bytes.subarray(0, boundary));
  try {
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.nlink !== 1 || stat.dev !== before.dev || stat.ino !== before.ino ||
        stat.size !== bytes.length || !readFileSync(path).equals(bytes) || readSafeguardHold(dir)?.id !== hold.id) {
      throw Error("Transcript moved during backup");
    }
    saveSafeguardHold(dir, { ...hold, backup });
    renameSync(tmp, path);
    fsyncDir(dirname(path));
    sweepSafeguardBackups(dir, { protectName: backupName });
    fsyncDir(folder);
  } catch (error) {
    unlinkQuiet(tmp);
    throw error;
  }
  return backup;
}

// ── M-5948: Model-switch safeguard turn trim & one-click Undo (async chunked streaming) ──

export type SafeguardCutMode = "turn_duration" | "pre_queue_fallback";

export interface SafeguardTrimInspection {
  sessionId: string;
  switchId: string;
  switchUuid: string;
  root: string;
  path: string;
  dev: number;
  ino: number;
  size: number;
  sha256: string;
  boundary: number;
  keepLines: number;
  removeLines: number;
  removeTurns: number;
  laterTurns: number;
  flaggedAt: number;
  cutMode: SafeguardCutMode;
  originalModel: string;
  servedModel: string;
}

export function buildSafeguardTrimNote(flaggedAt: number | null | undefined, removeTurns: number, originalModel: string): string {
  const d = typeof flaggedAt === "number" && Number.isFinite(flaggedAt) ? new Date(flaggedAt) : null;
  const iso = d && Number.isFinite(d.getTime()) ? d.toISOString() : null;
  const turnsLabel = removeTurns === 1 ? "1 turn" : `${removeTurns} turns`;
  const when = iso ? `from ${iso} ` : "";
  return `[system:safeguard-trim] An administrator trimmed this conversation back to before a safeguard-flagged turn ${when}(${turnsLabel} removed) so the session resumes on ${originalModel}. Files changed, messages sent, and task cards updated since then stay as they are — check current state before repeating any work when your next task arrives. No action or tool call is needed right now. AgEnD sends this once.`;
}

export function buildSafeguardUndoNote(): string {
  return "[system:safeguard-trim-undo] An administrator restored the earlier conversation backup from before the trim. Check current files, messages, and task cards before repeating any work when your next task arrives. No action or tool call is needed right now. AgEnD sends this once.";
}

function assertBoundTranscriptPath(root: string, path: string, sessionId: string): void {
  if (!uuid.test(sessionId) || resolve(path) !== join(resolve(root), sessionId + ".jsonl")) {
    throw new SafeguardRefusalError("failed", "Unbound Claude transcript");
  }
  let real: string;
  try { real = realpathSync(path); } catch { throw new SafeguardRefusalError("failed", "Missing Claude transcript"); }
  if (real !== resolve(path)) throw new SafeguardRefusalError("failed", "Symlinked Claude transcript");
}

/** O(1) pre-stop check: dev/ino/size/nlink/realpath without re-hashing the whole file. */
export function statSafeguardTranscript(root: string, path: string, sessionId: string): { dev: number; ino: number; size: number } {
  assertBoundTranscriptPath(root, path, sessionId);
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.nlink !== 1 || stat.size <= 0 || stat.size > SAFEGUARD_MAX_FILE_BYTES) {
    throw new SafeguardRefusalError("transcript_changed", "Unsafe transcript stat");
  }
  return { dev: stat.dev, ino: stat.ino, size: stat.size };
}

export interface SafeguardUndoCheckCache {
  undoId: string;
  dev: number;
  ino: number;
  size: number;
  mtimeMs: number;
  ok: boolean;
}

/**
 * Fast, stat-cached check for Needs-you visibility (Lumen item 1): returns the unexpired
 * SafeguardLastTrim only while the server would still accept an undo (backup present,
 * session/profile match, live transcript has not diverged beyond the allowed note/exit tail).
 */
export function checkSafeguardUndoAvailable(
  dir: string,
  root: string,
  path: string,
  sessionId: string,
  profile: string | null,
  cache?: Map<string, SafeguardUndoCheckCache>,
  cacheKey?: string,
  now = Date.now(),
): SafeguardLastTrim | null {
  const lastTrim = readLastSafeguardTrim(dir, now);
  if (!lastTrim || lastTrim.sessionId !== sessionId || lastTrim.profile !== profile) return null;
  try {
    const folder = join(dir, BACKUPS_DIR);
    if (realpathSync(folder) !== join(realpathSync(dir), BACKUPS_DIR)) return null;
    const backupPath = join(folder, lastTrim.backupName);
    if (resolve(backupPath) !== join(resolve(folder), lastTrim.backupName) || realpathSync(backupPath) !== join(realpathSync(folder), lastTrim.backupName)) return null;
    const bStat = lstatSync(backupPath);
    if (!bStat.isFile() || bStat.nlink !== 1 || bStat.size !== lastTrim.backupSize) return null;

    assertBoundTranscriptPath(root, path, sessionId);
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size < lastTrim.cutSize || stat.size > SAFEGUARD_MAX_FILE_BYTES) return null;
    const trailingBytes = stat.size - lastTrim.cutSize;
    if (trailingBytes > SAFEGUARD_UNDO_TRAILING_MAX_BYTES) return null;

    if (cache && cacheKey) {
      const hit = cache.get(cacheKey);
      if (hit && hit.undoId === lastTrim.undoId && hit.dev === stat.dev && hit.ino === stat.ino &&
          hit.size === stat.size && hit.mtimeMs === stat.mtimeMs) {
        return hit.ok ? lastTrim : null;
      }
    }

    let ok = true;
    if (trailingBytes > 0) {
      const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
      try {
        const buf = Buffer.allocUnsafe(trailingBytes);
        let filled = 0;
        while (filled < trailingBytes) {
          const n = readSync(fd, buf, filled, trailingBytes - filled, lastTrim.cutSize + filled);
          if (n <= 0) { ok = false; break; }
          filled += n;
        }
        if (ok) {
          if (buf.at(-1) !== 10) ok = false;
          else {
            const lines = buf.toString("utf8").split("\n").slice(0, -1);
            ok = isAllowedUndoTrailingLines(lines, sessionId, lastTrim.noteHash);
          }
        }
      } finally { closeSync(fd); }
    }

    if (cache && cacheKey) {
      cache.set(cacheKey, { undoId: lastTrim.undoId, dev: stat.dev, ino: stat.ino, size: stat.size, mtimeMs: stat.mtimeMs, ok });
    }
    return ok ? lastTrim : null;
  } catch {
    return null;
  }
}

function extractUserText(message: any): string | null {
  if (!message || message.role !== "user") return null;
  if (typeof message.content === "string") return message.content;
  if (Array.isArray(message.content) && message.content.length > 0 &&
      message.content.every((b: any) => b?.type === "text" && typeof b.text === "string")) {
    return message.content.map((b: { text: string }) => b.text).join("\n");
  }
  return null;
}

function isOpeningUserPrompt(row: any): boolean {
  if (!isClaudeMainRecord(row) || row.type !== "user" || row.message?.role !== "user") return false;
  const content = row.message.content;
  if (typeof content === "string") return content.trim().length > 0;
  if (!Array.isArray(content) || content.length === 0) return false;
  // Fable Note #4: a record carrying a tool_result (even alongside a text block) is mid-turn, never a new turn start.
  if (content.some((b: any) => b?.type === "tool_result")) return false;
  return content.some((b: any) => (b?.type === "text" && typeof b.text === "string" && b.text.trim().length > 0) || b?.type === "image");
}

export function isAllowedSafeguardExitRecord(row: any, sessionId: string): boolean {
  if (!row || typeof row !== "object" || Array.isArray(row)) return false;
  if (typeof row.type !== "string" || !ALLOWED_EXIT_TYPES.has(row.type)) return false;
  if (row.sessionId !== sessionId || (row.session_id !== undefined && row.session_id !== sessionId)) return false;
  if (row.message !== undefined || row.uuid !== undefined) return false;
  if (row.type === "cost-state" && !Number.isFinite(row.totalDuration)) return false;
  if (row.type === "last-prompt" && typeof row.lastPrompt !== "string") return false;
  return true;
}

function parseSwitchUuid(switchId: string, sessionId: string): string | null {
  const prefix = `${sessionId}:notice:`;
  if (!switchId.startsWith(prefix)) return null;
  const id = switchId.slice(prefix.length);
  return uuid.test(id) ? id : null;
}

async function yieldIfNeeded(tickStartRef: { t: number }, checkAlive?: () => void): Promise<void> {
  if (performance.now() - tickStartRef.t >= STREAM_YIELD_MS) {
    await new Promise<void>(r => setImmediate(r));
    tickStartRef.t = performance.now();
    checkAlive?.();
  }
}

async function hashFileAsync(path: string, expectedSize: number, checkAlive?: () => void): Promise<string> {
  const fh = await openAsync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    checkAlive?.();
    const stat = await fh.stat();
    if (!stat.isFile() || stat.nlink !== 1 || stat.size !== expectedSize) {
      throw new SafeguardRefusalError("failed", "Backup verification stat mismatch");
    }
    const hash = createHash("sha256");
    const chunk = Buffer.allocUnsafe(STREAM_CHUNK_BYTES);
    const tick = { t: performance.now() };
    let pos = 0;
    while (pos < expectedSize) {
      const { bytesRead } = await fh.read(chunk, 0, Math.min(chunk.length, expectedSize - pos), pos);
      checkAlive?.();
      if (bytesRead <= 0) break;
      hash.update(chunk.subarray(0, bytesRead));
      pos += bytesRead;
      await yieldIfNeeded(tick, checkAlive);
    }
    if (pos !== expectedSize) throw new SafeguardRefusalError("failed", "Short backup read");
    return hash.digest("hex");
  } finally {
    await fh.close();
  }
}

/**
 * Stream-inspect a bound Claude transcript asynchronously (256 KiB chunks, ~4ms event-loop yields)
 * to compute the exact M-5948 cut boundary and fingerprint without blocking the Fleet thread.
 */
export async function inspectSafeguardTrim(
  root: string,
  path: string,
  opts: { sessionId: string; switchId: string; configuredModel?: string | null },
): Promise<SafeguardTrimInspection> {
  const { sessionId, switchId } = opts;
  const switchUuid = parseSwitchUuid(switchId, sessionId);
  if (!switchUuid) throw new SafeguardRefusalError("missing_boundary", "Unrecognized switch id");
  assertBoundTranscriptPath(root, path, sessionId);

  const fh = await openAsync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = await fh.stat();
    if (!stat.isFile() || stat.nlink !== 1 || stat.size <= 0 || stat.size > SAFEGUARD_MAX_FILE_BYTES) {
      throw new SafeguardRefusalError("missing_boundary", "Unsafe or empty transcript");
    }
    const totalSize = stat.size;
    const hash = createHash("sha256");
    const chunk = Buffer.allocUnsafe(STREAM_CHUNK_BYTES);
    const tick = { t: performance.now() };

    interface LineMeta {
      idx: number;
      byteStart: number;
      byteEnd: number;
      type: string;
      subtype: string | null;
      isMain: boolean;
      isOpeningPrompt: boolean;
      pendingEnqueuesAfter: number;
      servedModel: string | null;
    }

    const lines: LineMeta[] = [];
    const usersByUuid = new Map<string, { idx: number; openingIdx: number; timestamp: number | null }>();
    const safeguardSwitches: Array<{
      idx: number;
      uuid: string;
      originalModel: string;
      servedModel: string;
      refusedUserMessageUuid: string | null;
      timestamp: number;
    }> = [];
    const compactBoundaryIndices: number[] = [];

    let currentTurnOpenIdx = -1;
    let pendingEnqueues = 0;
    let carry = Buffer.alloc(0);
    let filePos = 0;
    let lineByteStart = 0;
    let endedWithNewline = false;

    while (filePos < totalSize) {
      const { bytesRead } = await fh.read(chunk, 0, Math.min(chunk.length, totalSize - filePos), filePos);
      if (bytesRead <= 0) break;
      filePos += bytesRead;
      const slice = chunk.subarray(0, bytesRead);
      hash.update(slice);
      endedWithNewline = slice[bytesRead - 1] === 10;

      const data = carry.length ? Buffer.concat([carry, slice]) : slice;
      let start = 0;
      while (true) {
        const nl = data.indexOf(10, start);
        if (nl < 0) break;
        const lineLen = nl - start;
        if (lineLen > SAFEGUARD_MAX_LINE_BYTES) {
          throw new SafeguardRefusalError("missing_boundary", "Line exceeds bound");
        }
        const rawLine = data.toString("utf8", start, nl);
        let row: any;
        try { row = JSON.parse(rawLine); } catch {
          throw new SafeguardRefusalError("missing_boundary", "Malformed JSONL line");
        }
        if (row.sessionId && row.sessionId !== sessionId) {
          throw new SafeguardRefusalError("transcript_changed", "Foreign sessionId in transcript");
        }
        if (row.session_id && row.session_id !== sessionId) {
          throw new SafeguardRefusalError("transcript_changed", "Foreign session_id in transcript");
        }

        const idx = lines.length;
        const byteEnd = lineByteStart + lineLen + 1;
        const main = isClaudeMainRecord(row);
        const type = typeof row.type === "string" ? row.type : "";
        const subtype = typeof row.subtype === "string" ? row.subtype : null;

        if (type === "queue-operation") {
          if (row.operation === "enqueue") pendingEnqueues++;
          else if ((row.operation === "dequeue" || row.operation === "remove") && pendingEnqueues > 0) pendingEnqueues--;
        }

        const opening = isOpeningUserPrompt(row);
        if (opening) currentTurnOpenIdx = idx;
        if (main && type === "user" && typeof row.uuid === "string" && uuid.test(row.uuid)) {
          const ts = typeof row.timestamp === "string" ? Date.parse(row.timestamp) : NaN;
          usersByUuid.set(row.uuid, {
            idx,
            openingIdx: currentTurnOpenIdx >= 0 ? currentTurnOpenIdx : idx,
            timestamp: Number.isFinite(ts) ? ts : null,
          });
        }
        if (main && type === "system" && subtype === "compact_boundary") {
          compactBoundaryIndices.push(idx);
        }

        const parsed = parseClaudeModelRecord(row);
        let servedModel: string | null = null;
        if (parsed?.kind === "served") {
          servedModel = parsed.served;
        } else if (parsed?.kind === "switch" && parsed.cause === "safeguards" && parsed.scope === "session") {
          safeguardSwitches.push({
            idx,
            uuid: row.uuid,
            originalModel: parsed.original!,
            servedModel: parsed.served,
            refusedUserMessageUuid: typeof row.refusedUserMessageUuid === "string" && uuid.test(row.refusedUserMessageUuid)
              ? row.refusedUserMessageUuid : null,
            timestamp: parsed.at,
          });
        }

        lines.push({
          idx,
          byteStart: lineByteStart,
          byteEnd,
          type,
          subtype,
          isMain: main,
          isOpeningPrompt: opening,
          pendingEnqueuesAfter: pendingEnqueues,
          servedModel,
        });

        lineByteStart = byteEnd;
        start = nl + 1;
        await yieldIfNeeded(tick);
      }

      if (data.length - start > SAFEGUARD_MAX_LINE_BYTES) {
        throw new SafeguardRefusalError("missing_boundary", "Unterminated line exceeds bound");
      }
      carry = start < data.length ? Buffer.from(data.subarray(start)) : Buffer.alloc(0);
    }

    if (filePos !== totalSize || carry.length !== 0 || !endedWithNewline) {
      throw new SafeguardRefusalError("transcript_changed", "Incomplete transcript");
    }

    // Condition #4: locate the exact session-scoped safeguard switch named by the Needs-you item.
    const namedPos = safeguardSwitches.findIndex(s => s.uuid === switchUuid);
    if (namedPos < 0) {
      throw new SafeguardRefusalError("missing_boundary", "Named safeguard switch not found");
    }
    const named = safeguardSwitches[namedPos]!;

    // Fable Recommendation: refuse double-switch chains in v1 (an earlier session-scoped safeguard
    // switch with no intervening configured/original-model assistant reply).
    const wantedNorm = normalizeClaudeModel(opts.configuredModel || named.originalModel) ?? normalizeClaudeModel(named.originalModel);
    if (namedPos > 0) {
      const prev = safeguardSwitches[namedPos - 1]!;
      let recoveredBetween = false;
      for (let i = prev.idx + 1; i < named.idx; i++) {
        const s = lines[i]!.servedModel;
        if (s && wantedNorm && normalizeClaudeModel(s) === wantedNorm) {
          recoveredBetween = true;
          break;
        }
      }
      if (!recoveredBetween) {
        throw new SafeguardRefusalError("missing_boundary", "Chained safeguard model switches require manual review");
      }
    }

    if (!named.refusedUserMessageUuid) {
      throw new SafeguardRefusalError("missing_boundary", "Missing refusedUserMessageUuid");
    }
    const refusedUser = usersByUuid.get(named.refusedUserMessageUuid);
    if (!refusedUser || refusedUser.idx >= named.idx) {
      throw new SafeguardRefusalError("missing_boundary", "refusedUserMessageUuid not found before flag");
    }
    const openingIdx = refusedUser.openingIdx;
    const openingLine = lines[openingIdx];
    if (!openingLine || !openingLine.isOpeningPrompt) {
      throw new SafeguardRefusalError("missing_boundary", "Opening user prompt not found");
    }

    // Compaction after the flagged turn: refuse cleanly.
    if (compactBoundaryIndices.some(ci => ci > openingIdx)) {
      throw new SafeguardRefusalError("compacted_after_flag", "Conversation was compacted after the flagged turn");
    }

    // First turn check: must have an earlier main-thread turn to go back to.
    const hasPriorTurn = lines.slice(0, openingIdx).some(l => l.isOpeningPrompt);
    if (!hasPriorTurn) {
      throw new SafeguardRefusalError("no_prior_turn", "First turn was flagged");
    }

    // Cut rule (proved by START #1c/#1d/#1e):
    //  1) Prefer main-thread turn_duration between prior assistant and openingIdx (matches 12-03 manual recipe).
    //  2) Fallback when prior turn lacked turn_duration (interrupted / -p): cut immediately before
    //     contiguous leading queue-operation / api-request-route records directly before openingIdx.
    let cutIdx = -1;
    let cutMode: SafeguardCutMode = "pre_queue_fallback";
    for (let i = openingIdx - 1; i >= 0; i--) {
      const row = lines[i]!;
      if (row.isMain && row.type === "system" && row.subtype === "turn_duration") {
        cutIdx = i + 1;
        cutMode = "turn_duration";
        break;
      }
      if (row.isMain && row.type === "assistant") break;
    }
    if (cutIdx < 0) {
      cutIdx = openingIdx;
      while (cutIdx > 0 && (lines[cutIdx - 1]!.type === "queue-operation" || lines[cutIdx - 1]!.type === "api-request-route")) {
        cutIdx--;
      }
      cutMode = "pre_queue_fallback";
    }
    if (cutIdx <= 0) {
      throw new SafeguardRefusalError("no_prior_turn", "No kept prefix before flagged turn");
    }

    // Condition #2: refuse if the kept prefix holds an unmatched queue-operation enqueue without its dequeue/remove.
    if (lines[cutIdx - 1]!.pendingEnqueuesAfter > 0) {
      throw new SafeguardRefusalError("missing_boundary", "Kept prefix has an unmatched queued prompt");
    }

    const boundary = lines[cutIdx - 1]!.byteEnd;
    let removeTurns = 0;
    for (let i = openingIdx; i < lines.length; i++) {
      if (lines[i]!.isOpeningPrompt) removeTurns++;
    }
    if (removeTurns < 1) removeTurns = 1;

    const openingUserMeta = [...usersByUuid.values()].find(u => u.idx === openingIdx);
    const flaggedAt = openingUserMeta?.timestamp ?? refusedUser.timestamp ?? named.timestamp;

    return {
      sessionId,
      switchId,
      switchUuid,
      root,
      path,
      dev: stat.dev,
      ino: stat.ino,
      size: totalSize,
      sha256: hash.digest("hex"),
      boundary,
      keepLines: cutIdx,
      removeLines: lines.length - cutIdx,
      removeTurns,
      laterTurns: removeTurns - 1,
      flaggedAt,
      cutMode,
      originalModel: named.originalModel,
      servedModel: named.servedModel,
    };
  } finally {
    await fh.close();
  }
}

/**
 * Execute the M-5948 cut asynchronously inside stopped() under a strict deadline and re-checks
 * after every await (Fable Conditions #1b, #5, #6, #7, #8).
 */
export async function cutSafeguardTrim(
  dir: string,
  plan: SafeguardTrimInspection,
  opts: {
    profile: string | null;
    noteHash: string;
    checkAlive: () => void;
    onPostRenameWarn?: (err: unknown) => void;
    timeoutMs?: number;
    now?: number;
  },
): Promise<{ backupName: string; undoId: string; lastTrim: SafeguardLastTrim }> {
  const deadline = Date.now() + (opts.timeoutMs ?? SAFEGUARD_STOPPED_TIMEOUT_MS);
  const alive = () => {
    if (Date.now() > deadline) throw new SafeguardRefusalError("failed", "Safeguard cut timed out");
    opts.checkAlive();
  };
  alive();
  assertBoundTranscriptPath(plan.root, plan.path, plan.sessionId);

  const folder = ensurePrivateBackupDir(dir);
  const backupName = `${plan.sessionId}-${randomUUID()}.jsonl`;
  const backupPath = join(folder, backupName);
  const tmpPath = `${plan.path}.${randomUUID()}`;
  const lastTrimPath = join(folder, LAST_TRIM_FILE);
  let priorLastTrimBytes: Buffer | null = null;
  try {
    const st = lstatSync(lastTrimPath);
    if (st.isFile() && st.nlink === 1 && st.size <= 8192) priorLastTrimBytes = readFileSync(lastTrimPath);
  } catch { /* absent or non-file (caught before rename when writing last-trim.json) */ }
  let wroteLastTrim = false;
  let renamed = false;

  const src = await openAsync(plan.path, constants.O_RDONLY | constants.O_NOFOLLOW);
  let backupFh: Awaited<ReturnType<typeof openAsync>> | null = null;
  let tmpFh: Awaited<ReturnType<typeof openAsync>> | null = null;
  try {
    alive();
    const stat = await src.stat();
    if (!stat.isFile() || stat.nlink !== 1 || stat.dev !== plan.dev || stat.ino !== plan.ino ||
        stat.size < plan.size || stat.size > SAFEGUARD_MAX_FILE_BYTES) {
      throw new SafeguardRefusalError("transcript_changed", "Transcript moved or shrank before cut");
    }
    const totalSize = stat.size;
    const appendedBytes = totalSize - plan.size;
    if (appendedBytes > SAFEGUARD_EXIT_APPEND_MAX_BYTES) {
      throw new SafeguardRefusalError("transcript_changed", "Exit append exceeds byte bound");
    }

    backupFh = await openAsync(backupPath, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600);
    tmpFh = await openAsync(tmpPath, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600);

    const prefixHash = createHash("sha256");
    const backupHash = createHash("sha256");
    const cutHash = createHash("sha256");
    const trailingParts: Buffer[] = [];
    const chunk = Buffer.allocUnsafe(STREAM_CHUNK_BYTES);
    const tick = { t: performance.now() };
    let pos = 0;

    while (pos < totalSize) {
      alive();
      const { bytesRead } = await src.read(chunk, 0, Math.min(chunk.length, totalSize - pos), pos);
      alive();
      if (bytesRead <= 0) break;
      const slice = chunk.subarray(0, bytesRead);

      // Write full bytes to backup
      await backupFh.write(slice, 0, bytesRead);
      backupHash.update(slice);

      // Prefix bytes [0, plan.size) must match plan.sha256 byte-for-byte
      if (pos < plan.size) {
        const prefixEnd = Math.min(bytesRead, plan.size - pos);
        prefixHash.update(slice.subarray(0, prefixEnd));
      }

      // Cut bytes [0, plan.boundary) written to temp file
      if (pos < plan.boundary) {
        const cutEnd = Math.min(bytesRead, plan.boundary - pos);
        const cutSlice = slice.subarray(0, cutEnd);
        await tmpFh.write(cutSlice, 0, cutEnd);
        cutHash.update(cutSlice);
      }

      // Collect bounded trailing exit bytes [plan.size, totalSize)
      if (pos + bytesRead > plan.size) {
        const trailStart = Math.max(0, plan.size - pos);
        trailingParts.push(Buffer.from(slice.subarray(trailStart)));
      }

      pos += bytesRead;
      await yieldIfNeeded(tick, alive);
    }

    if (pos !== totalSize) throw new SafeguardRefusalError("transcript_changed", "Short read during cut");
    if (prefixHash.digest("hex") !== plan.sha256) {
      throw new SafeguardRefusalError("transcript_changed", "Transcript content changed before stop");
    }

    // Validate bounded exit appends (empirically verified 2.1.358 set from START #1e)
    if (appendedBytes > 0) {
      const trailing = Buffer.concat(trailingParts);
      if (trailing.length !== appendedBytes || trailing.at(-1) !== 10) {
        throw new SafeguardRefusalError("transcript_changed", "Incomplete exit append");
      }
      const trailingLines = trailing.toString("utf8").split("\n").slice(0, -1);
      if (trailingLines.length > SAFEGUARD_EXIT_APPEND_MAX_LINES) {
        throw new SafeguardRefusalError("transcript_changed", "Exit append exceeds line bound");
      }
      for (const line of trailingLines) {
        let row: any;
        try { row = JSON.parse(line); } catch {
          throw new SafeguardRefusalError("transcript_changed", "Malformed exit append");
        }
        if (!isAllowedSafeguardExitRecord(row, plan.sessionId)) {
          throw new SafeguardRefusalError("transcript_changed", "Unexpected record appended on exit");
        }
      }
    }

    await backupFh.sync();
    await backupFh.close();
    backupFh = null;
    await tmpFh.sync();
    await tmpFh.close();
    tmpFh = null;

    const backupSha256 = backupHash.digest("hex");
    const cutSha256 = cutHash.digest("hex");

    // Verify backup integrity on async read-back before touching live transcript
    const verifiedBackupHash = await hashFileAsync(backupPath, totalSize, alive);
    if (verifiedBackupHash !== backupSha256) {
      throw new SafeguardRefusalError("failed", "Backup digest verification failed");
    }

    // Final synchronous guard + persist undo metadata BEFORE the atomic transcript rename (Fable S-1435 blocker):
    // if writing last-trim.json fails (e.g., EISDIR), the live transcript stays completely untouched.
    alive();
    const finalStat = lstatSync(plan.path);
    if (!finalStat.isFile() || finalStat.nlink !== 1 || finalStat.dev !== plan.dev ||
        finalStat.ino !== plan.ino || finalStat.size !== totalSize) {
      throw new SafeguardRefusalError("transcript_changed", "Transcript moved before rename");
    }

    const now = opts.now ?? Date.now();
    const undoId = randomUUID();
    const lastTrim: SafeguardLastTrim = {
      v: 1,
      undoId,
      sessionId: plan.sessionId,
      profile: opts.profile,
      switchId: plan.switchId,
      originalModel: plan.originalModel,
      servedModel: plan.servedModel,
      backupName,
      backupSize: totalSize,
      backupSha256,
      cutSize: plan.boundary,
      cutSha256,
      noteHash: opts.noteHash,
      createdAt: now,
    };
    writeLastSafeguardTrim(dir, lastTrim);
    wroteLastTrim = true;

    renameSync(tmpPath, plan.path);
    renamed = true;

    // Once renameSync committed, never throw: catch and log any cleanup/sweep error and return success.
    try { fsyncDir(dirname(plan.path)); } catch (e) { opts.onPostRenameWarn?.(e); }
    try { fsyncDir(folder); } catch (e) { opts.onPostRenameWarn?.(e); }
    try { clearSafeguardRestartStores(dir); } catch (e) { opts.onPostRenameWarn?.(e); }
    try { sweepSafeguardBackups(dir, { now, protectName: backupName }); } catch (e) { opts.onPostRenameWarn?.(e); }
    return { backupName, undoId, lastTrim };
  } catch (err) {
    if (tmpFh) { try { await tmpFh.close(); } catch { /* ignore */ } }
    if (backupFh) { try { await backupFh.close(); } catch { /* ignore */ } }
    if (!renamed) {
      unlinkQuiet(tmpPath);
      unlinkQuiet(backupPath);
      if (wroteLastTrim) {
        try {
          if (priorLastTrimBytes) {
            const restoreTmp = lastTrimPath + "." + randomUUID();
            writePrivate(restoreTmp, priorLastTrimBytes);
            renameSync(restoreTmp, lastTrimPath);
          } else {
            unlinkQuiet(lastTrimPath);
          }
        } catch { /* best effort rollback of last-trim.json */ }
      }
    }
    throw err;
  } finally {
    await src.close().catch(() => {});
  }
}

/**
 * Validate trailing lines after cutSize for Undo (Fable Condition #8 + allowlist delta jknzkv):
 *  - Whole tail: <= 64 lines, <= 256 KiB
 *  - Exit/lifecycle types (ALLOWED_EXIT_TYPES): same session, no message, no uuid
 *  - file-history-snapshot: <= 2, messageId === note user record uuid, no message
 *  - api-request: same session, no message, <= 8
 *  - queue-operation: same session, enqueue matches noteHash (or dequeue/remove)
 *  - At most 1 user prompt (matched by noteHash), zero tool_use in assistant reply, turn_duration after note user
 *  - Any type not on this list refuses undo with 409.
 */
export function isAllowedUndoTrailingLines(lines: readonly string[], sessionId: string, noteHash: string): boolean {
  if (lines.length > SAFEGUARD_UNDO_TRAILING_MAX_LINES) return false;
  let noteUserUuid: string | null = null;
  let apiRequestCount = 0;
  const snapshotMessageIds: string[] = [];

  for (const line of lines) {
    let row: any;
    try { row = JSON.parse(line); } catch { return false; }
    if (!row || typeof row !== "object" || Array.isArray(row)) return false;
    const type = typeof row.type === "string" ? row.type : "";

    if (ALLOWED_EXIT_TYPES.has(type)) {
      if (!isAllowedSafeguardExitRecord(row, sessionId)) return false;
      continue;
    }
    if (type === "file-history-snapshot") {
      if (row.message !== undefined) return false;
      if (row.sessionId !== undefined && row.sessionId !== sessionId) return false;
      if (typeof row.messageId !== "string" || !uuid.test(row.messageId)) return false;
      snapshotMessageIds.push(row.messageId);
      if (snapshotMessageIds.length > SAFEGUARD_UNDO_MAX_SNAPSHOTS) return false;
      continue;
    }
    if (type === "api-request") {
      if (row.message !== undefined || row.sessionId !== sessionId) return false;
      if (row.session_id !== undefined && row.session_id !== sessionId) return false;
      apiRequestCount++;
      if (apiRequestCount > SAFEGUARD_UNDO_MAX_API_REQUESTS) return false;
      continue;
    }
    if (row.sessionId !== sessionId || (row.session_id !== undefined && row.session_id !== sessionId)) return false;
    if (type === "queue-operation") {
      if (row.operation === "enqueue") {
        if (typeof row.content !== "string" || promptDigest(row.content) !== noteHash) return false;
      } else if (row.operation !== "dequeue" && row.operation !== "remove") {
        return false;
      }
      continue;
    }
    if (type === "system" && row.subtype === "turn_duration" && isClaudeMainRecord(row)) {
      if (!noteUserUuid) return false;
      continue;
    }
    if (type === "user" && isClaudeMainRecord(row)) {
      if (noteUserUuid) return false; // At most ONE user prompt: AgEnD's own post-restart note
      if (typeof row.uuid !== "string" || !uuid.test(row.uuid)) return false;
      const txt = extractUserText(row.message);
      if (txt === null || promptDigest(txt) !== noteHash) return false;
      noteUserUuid = row.uuid;
      continue;
    }
    if (type === "assistant" && isClaudeMainRecord(row)) {
      if (!noteUserUuid) return false;
      const content = row.message?.content;
      if (Array.isArray(content) && content.some((b: any) => b?.type === "tool_use" || b?.type === "server_tool_use")) {
        return false; // Refuse if the agent ran any tool after the cut
      }
      continue;
    }
    return false;
  }

  for (const mid of snapshotMessageIds) {
    if (!noteUserUuid || mid !== noteUserUuid) return false;
  }
  return true;
}

/**
 * Restore the pre-cut backup asynchronously inside stopped() (Fable Conditions #5, #6, #7, #8).
 * Backs up the current post-cut file first, refuses if any real turn or tool_use occurred after
 * the cut, restores atomically, and clears the exact same 5 stale restart-time stores.
 */
export async function undoSafeguardTrim(
  dir: string,
  root: string,
  path: string,
  opts: {
    undoId: string;
    sessionId: string;
    profile: string | null;
    beforeDev: number;
    beforeIno: number;
    checkAlive: () => void;
    onPostRenameWarn?: (err: unknown) => void;
    timeoutMs?: number;
    now?: number;
  },
): Promise<{ restoredBackupName: string; postCutBackupName: string }> {
  const now = opts.now ?? Date.now();
  const deadline = Date.now() + (opts.timeoutMs ?? SAFEGUARD_STOPPED_TIMEOUT_MS);
  const alive = () => {
    if (Date.now() > deadline) throw new SafeguardRefusalError("failed", "Safeguard undo timed out");
    opts.checkAlive();
  };
  alive();
  assertBoundTranscriptPath(root, path, opts.sessionId);

  const lastTrim = readLastSafeguardTrim(dir, now);
  if (!lastTrim || lastTrim.undoId !== opts.undoId || lastTrim.sessionId !== opts.sessionId || lastTrim.profile !== opts.profile) {
    throw new SafeguardRefusalError("stale_plan", "Undo record expired or does not match session");
  }

  const folder = ensurePrivateBackupDir(dir);
  const restorePath = join(folder, lastTrim.backupName);
  if (resolve(restorePath) !== join(resolve(folder), lastTrim.backupName) || realpathSync(restorePath) !== join(realpathSync(folder), lastTrim.backupName)) {
    throw new SafeguardRefusalError("failed", "Unsafe restore backup path");
  }

  const postCutBackupName = `${opts.sessionId}-${randomUUID()}.jsonl`;
  const postCutBackupPath = join(folder, postCutBackupName);
  const tmpPath = `${path}.${randomUUID()}`;
  let renamed = false;

  const liveFh = await openAsync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  let postCutFh: Awaited<ReturnType<typeof openAsync>> | null = null;
  let restoreFh: Awaited<ReturnType<typeof openAsync>> | null = null;
  let tmpFh: Awaited<ReturnType<typeof openAsync>> | null = null;

  try {
    alive();
    const liveStat = await liveFh.stat();
    if (!liveStat.isFile() || liveStat.nlink !== 1 || liveStat.dev !== opts.beforeDev || liveStat.ino !== opts.beforeIno ||
        liveStat.size < lastTrim.cutSize || liveStat.size > SAFEGUARD_MAX_FILE_BYTES) {
      throw new SafeguardRefusalError("undo_changed", "Transcript moved or shrank after cut");
    }
    const liveSize = liveStat.size;
    const trailingBytes = liveSize - lastTrim.cutSize;
    if (trailingBytes > SAFEGUARD_UNDO_TRAILING_MAX_BYTES) {
      throw new SafeguardRefusalError("undo_changed", "Conversation moved on after cut");
    }

    // 1. Stream live transcript: verify cut prefix SHA-256, validate trailing note/exit lines, and back up current file.
    postCutFh = await openAsync(postCutBackupPath, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600);
    const cutPrefixHash = createHash("sha256");
    const postCutHash = createHash("sha256");
    const trailingParts: Buffer[] = [];
    const chunk = Buffer.allocUnsafe(STREAM_CHUNK_BYTES);
    const tick = { t: performance.now() };
    let pos = 0;

    while (pos < liveSize) {
      alive();
      const { bytesRead } = await liveFh.read(chunk, 0, Math.min(chunk.length, liveSize - pos), pos);
      alive();
      if (bytesRead <= 0) break;
      const slice = chunk.subarray(0, bytesRead);
      await postCutFh.write(slice, 0, bytesRead);
      postCutHash.update(slice);
      if (pos < lastTrim.cutSize) {
        const end = Math.min(bytesRead, lastTrim.cutSize - pos);
        cutPrefixHash.update(slice.subarray(0, end));
      }
      if (pos + bytesRead > lastTrim.cutSize) {
        const start = Math.max(0, lastTrim.cutSize - pos);
        trailingParts.push(Buffer.from(slice.subarray(start)));
      }
      pos += bytesRead;
      await yieldIfNeeded(tick, alive);
    }

    if (pos !== liveSize || cutPrefixHash.digest("hex") !== lastTrim.cutSha256) {
      throw new SafeguardRefusalError("undo_changed", "Transcript prefix diverged after cut");
    }
    if (trailingBytes > 0) {
      const trailing = Buffer.concat(trailingParts);
      if (trailing.length !== trailingBytes || trailing.at(-1) !== 10) {
        throw new SafeguardRefusalError("undo_changed", "Incomplete trailing line after cut");
      }
      const trailingLines = trailing.toString("utf8").split("\n").slice(0, -1);
      if (!isAllowedUndoTrailingLines(trailingLines, opts.sessionId, lastTrim.noteHash)) {
        throw new SafeguardRefusalError("undo_changed", "New messages or tool calls occurred after cut");
      }
    }

    await postCutFh.sync();
    await postCutFh.close();
    postCutFh = null;

    // 2. Stream pre-cut backup to temp file while verifying its exact size and SHA-256.
    restoreFh = await openAsync(restorePath, constants.O_RDONLY | constants.O_NOFOLLOW);
    const restoreStat = await restoreFh.stat();
    if (!restoreStat.isFile() || restoreStat.nlink !== 1 || restoreStat.size !== lastTrim.backupSize) {
      throw new SafeguardRefusalError("failed", "Backup file changed or missing");
    }
    tmpFh = await openAsync(tmpPath, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600);
    const restoreHash = createHash("sha256");
    let rpos = 0;
    while (rpos < lastTrim.backupSize) {
      alive();
      const { bytesRead } = await restoreFh.read(chunk, 0, Math.min(chunk.length, lastTrim.backupSize - rpos), rpos);
      alive();
      if (bytesRead <= 0) break;
      const slice = chunk.subarray(0, bytesRead);
      await tmpFh.write(slice, 0, bytesRead);
      restoreHash.update(slice);
      rpos += bytesRead;
      await yieldIfNeeded(tick, alive);
    }
    if (rpos !== lastTrim.backupSize || restoreHash.digest("hex") !== lastTrim.backupSha256) {
      throw new SafeguardRefusalError("failed", "Backup SHA-256 mismatch");
    }

    await tmpFh.sync();
    await tmpFh.close();
    tmpFh = null;
    await restoreFh.close();
    restoreFh = null;

    // 3. Final guard immediately before atomic swap.
    alive();
    const finalStat = lstatSync(path);
    if (!finalStat.isFile() || finalStat.nlink !== 1 || finalStat.dev !== opts.beforeDev ||
        finalStat.ino !== opts.beforeIno || finalStat.size !== liveSize) {
      throw new SafeguardRefusalError("undo_changed", "Transcript moved during undo");
    }

    renameSync(tmpPath, path);
    renamed = true;

    // Once renameSync committed, never throw: catch and log any cleanup/sweep error and return success (Fable S-1435).
    try { fsyncDir(dirname(path)); } catch (e) { opts.onPostRenameWarn?.(e); }
    try { fsyncDir(folder); } catch (e) { opts.onPostRenameWarn?.(e); }
    try { clearSafeguardRestartStores(dir); } catch (e) { opts.onPostRenameWarn?.(e); }
    try { writeLastSafeguardTrim(dir, null); } catch (e) { opts.onPostRenameWarn?.(e); }
    try { sweepSafeguardBackups(dir, { now, protectName: postCutBackupName }); } catch (e) { opts.onPostRenameWarn?.(e); }

    return { restoredBackupName: lastTrim.backupName, postCutBackupName };
  } catch (err) {
    if (tmpFh) { try { await tmpFh.close(); } catch { /* ignore */ } }
    if (restoreFh) { try { await restoreFh.close(); } catch { /* ignore */ } }
    if (postCutFh) { try { await postCutFh.close(); } catch { /* ignore */ } }
    if (!renamed) {
      unlinkQuiet(tmpPath);
      unlinkQuiet(postCutBackupPath);
    }
    throw err;
  } finally {
    await liveFh.close().catch(() => {});
  }
}
