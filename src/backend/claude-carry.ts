/**
 * #1753: carry a Claude Code conversation across a credential-profile switch.
 *
 * Each profile is its own `CLAUDE_CONFIG_DIR`, and a conversation is a transcript under it:
 * `<config>/projects/<cwd key>/<session id>.jsonl`, with its `<session id>/` folder (subagents, tool results) beside it.
 * The new profile has no conversation for this directory, so a switch used to start fresh with a handover. Copying the
 * session into the new profile and making it the newest there lets the relaunch's `--continue` pick it up — verified on
 * a real account with claude 2.1.296 (#1753).
 *
 * Copy, never move: the old profile keeps its original untouched, so switching back still has it. Everything is written
 * under a temporary name and renamed into place, so claude never sees a half-copied transcript. A failure says why, and
 * the caller then starts fresh with a handover, as before. Up to the rename into place the target is left as it was;
 * the one step after it (dating the copy as the newest) can fail with the copy already there — or, switching back,
 * already in place of the older one — which the fresh start leaves unused.
 */
import { constants as fsConstants } from "node:fs";
import { copyFile, cp, mkdir, open, readdir, rename, rm, stat, statfs, utimes } from "node:fs/promises";
import { basename, join } from "node:path";
import { claudeProjectKey } from "./claude-code.js";

export type CarryResult =
  | { carried: true; sessionId: string; bytes: number; ms: number; replacedOlderCopy: boolean;
      /** M-5961: it goes on where it already was: nothing was copied. */
      inPlace?: true;
      /** M-3629: the target's own copy (a different history, older by its last turn), kept beside it under this name. */
      backedUp?: string;
      /** …and its session folder, when it had one. */
      backedUpFolder?: string }
  | { carried: false; reason: string };

export interface CarryRequest {
  /** The instance's session id (`<instanceDir>/session-id`), as read. */
  sessionId: string | null | undefined;
  workingDirectory: string;
  /** Config dirs as the CLI sees them (claudeConfigDirFor): the one being left, the one being switched to. */
  fromConfigDir: string;
  toConfigDir: string;
  now?: () => number;
  /** Once the transcript is in place, before the new CLI may append. */
  onTranscriptPlaced?: (copy: { path: string; ino: number; size: number }) => void;
  /** Optional cleanup receipt for the stopped source, only after a successful carry. */
  recordSource?: (path: string, project: string, session: string, before: import("node:fs").BigIntStats) => Promise<void>;
  /** M-5961: the source is the agent's conversation by definition: whatever the target holds under this id is moved aside, never preferred. */
  sourceIsOwn?: boolean;
  /** Free bytes on the target's filesystem; injectable for tests. */
  freeBytes?: (dir: string) => Promise<number>;
}

const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Room kept free beyond the copy itself. */
const SPACE_MARGIN = 64 * 1024 * 1024;
/** How much of an existing copy is compared, at its start and at its end, to tell an older copy from another history. */
const PREFIX_PROBE = 64 * 1024;

async function defaultFreeBytes(dir: string): Promise<number> {
  const s = await statfs(dir);
  return Number(s.bavail) * Number(s.bsize);
}

async function sizeOf(path: string): Promise<number | null> {
  try { return (await stat(path)).size; } catch { return null; }
}

async function treeBytes(dir: string): Promise<number> {
  let total = 0;
  let entries;
  try { entries = await readdir(dir, { withFileTypes: true }); } catch { return 0; }
  for (const e of entries) {
    const p = join(dir, e.name);
    if (e.isDirectory()) total += await treeBytes(p);
    else if (e.isFile()) total += (await sizeOf(p)) ?? 0;
  }
  return total;
}

async function readAt(path: string, offset: number, length: number): Promise<Buffer> {
  const fh = await open(path, "r");
  try {
    const buf = Buffer.alloc(length);
    const { bytesRead } = await fh.read(buf, 0, length, offset);
    return buf.subarray(0, bytesRead);
  } finally { await fh.close(); }
}

/**
 * Is `target` an older copy of `source` — the same conversation, cut shorter? (Switching back: A → B → A finds A's
 * original, which B's copy has since grown past.) All of it must stand at the source's beginning: what differs only in the
 * middle is another history, and is moved aside instead of overwritten.
 */
async function isOlderCopy(target: string, targetSize: number, source: string, sourceSize: number): Promise<boolean> {
  if (targetSize > sourceSize) return false;
  const files: Array<Awaited<ReturnType<typeof open>>> = [], CHUNK = 4 << 20, x = Buffer.alloc(CHUNK), y = Buffer.alloc(CHUNK);
  /** All of `length`, or what there is: one read can give less. */
  const fill = async (file: typeof files[number], into: Buffer, at: number, length: number) => { let n = 0; while (n < length) { const { bytesRead } = await file.read(into, n, length - n, at + n); if (!bytesRead) break; n += bytesRead; } return n; };
  try {
    for (const path of [target, source]) files.push(await open(path, "r"));
    // The end first: that is where two histories differ, and a long one needn't be read through to see it.
    const last = Math.max(0, targetSize - CHUNK), offsets = [last]; for (let at = 0; at < last; at += CHUNK) offsets.push(at);
    for (const at of offsets) {
      const length = Math.min(CHUNK, targetSize - at), read = await Promise.all([fill(files[0]!, x, at, length), fill(files[1]!, y, at, length)]);
      if (read[0] !== length || read[1] !== length || !x.subarray(0, length).equals(y.subarray(0, length))) return false;
    }
    return true;
  } finally { for (const file of files) await file.close(); }
}

/**
 * M-3629: when a transcript's last turn was (ms), from its own lines — not the file's mtime, which a carry sets to "now"
 * on purpose. The last line in its final PREFIX_PROBE bytes with a `timestamp` that parses; null if none.
 */
export async function lastTurnAt(path: string): Promise<number | null> {
  const size = await sizeOf(path);
  if (!size) return null;
  const at = Math.max(0, size - PREFIX_PROBE);
  const lines = (await readAt(path, at, size - at)).toString("utf8").split("\n");
  if (at > 0) lines.shift();                                  // a line cut by the probe's start is not read
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]!.trim();
    if (!line) continue;
    try {
      const ts = (JSON.parse(line) as { timestamp?: unknown }).timestamp;
      const n = typeof ts === "string" ? Date.parse(ts) : NaN;
      if (Number.isFinite(n)) return n;
    } catch { /* a partial or non-JSON line: look further back */ }
  }
  return null;
}
/** Where a target's own copy is kept when the source replaces it: beside it, under a name claude never reads as a transcript. */
export const carryBackupName = (name: string, at: number) => `${name}.agend-backup-${new Date(at).toISOString().replace(/[:.]/g, "-")}`;

/** The newest mtime (ms) among the other transcripts in the target's project folder. */
async function newestOtherTranscript(dir: string, except: string): Promise<number> {
  let newest = 0;
  try {
    for (const e of await readdir(dir, { withFileTypes: true })) {
      if (!e.isFile() || !e.name.endsWith(".jsonl") || e.name === except) continue;
      const m = (await stat(join(dir, e.name))).mtimeMs;
      if (m > newest) newest = m;
    }
  } catch { /* no folder yet */ }
  return newest;
}

/** M-5961: a start can move a version aside each time it copies: the newest few of a conversation are kept, each with its folder. */
const KEEP_BACKUPS = 3;
async function pruneBackups(dir: string, sid: string): Promise<void> {
  try {
    // Only names that carryBackupName gives: whatever else somebody put beside them is not AgEnD's to remove.
    const names = await readdir(dir), timesOf = (base: string) => names.flatMap((n) => n.startsWith(base) ? /^\.agend-backup-(\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-\d{3}Z)$/.exec(n.slice(base.length))?.[1] ?? [] : []).sort();
    const name = `${sid}.jsonl`, versions = timesOf(name), old = versions.slice(0, -KEEP_BACKUPS), remove = (base: string, time: string) => rm(join(dir, `${base}.agend-backup-${time}`), { recursive: true, force: true });
    // A folder belongs to the version it was moved aside with. AgEnD 2.5.1 named it a moment later than its transcript.
    for (const time of timesOf(sid)) { const of = versions.filter((v) => v <= time).at(-1); if (versions.length && (!of || old.includes(of))) await remove(sid, time); }
    for (const time of old) await remove(name, time);
  } catch { /* one too many is no harm */ }
}

export async function carryClaudeConversation(req: CarryRequest): Promise<CarryResult> {
  const started = performance.now();
  const sid = (req.sessionId ?? "").trim();
  if (!SESSION_ID.test(sid)) return { carried: false, reason: "no session id to carry" };
  if (!req.workingDirectory.trim()) return { carried: false, reason: "no working directory" };
  if (req.fromConfigDir === req.toConfigDir) return { carried: false, reason: "same config dir" };
  const key = claudeProjectKey(req.workingDirectory);
  const fromDir = join(req.fromConfigDir, "projects", key);
  const toDir = join(req.toConfigDir, "projects", key);
  const name = `${sid}.jsonl`;
  const source = join(fromDir, name), target = join(toDir, name);
  const sourceSize = await sizeOf(source);
  if (sourceSize === null) return { carried: false, reason: "the session's transcript is not in the old profile" };

  const targetSize = await sizeOf(target);
  let replacedOlderCopy = false, backup: string | null = null, backupFolder: string | null = null;
  /** #4408 review: the target as decided on (size, mtime); it must be the same at the swap, or the carry stops. */
  let targetStamp: { size: number; mtimeMs: number } | null = null;
  if (targetSize !== null) {
    // #4408 review: the target as it is BEFORE anything of it is read; every decision below is about this file, and it
    // must still be this file after the reads and at the swap (else a turn written meanwhile could lose to an older source).
    const before = await stat(target).catch(() => null);
    const unchanged = async () => { const st = await stat(target).catch(() => null);
      return !!before && !!st && st.size === before.size && st.mtimeMs === before.mtimeMs; };
    if (!await isOlderCopy(target, targetSize, source, sourceSize).catch(() => false)) {
      // M-3629: another history of this conversation (each profile went on with it). The source goes over it only when
      // its last turn is later; the target's copy is then kept beside it, never lost. Newer, the same, or unknown: refused.
      const [sourceAt, targetAt] = await Promise.all([lastTurnAt(source).catch(() => null), lastTurnAt(target).catch(() => null)]);
      if (!req.sourceIsOwn && (sourceAt === null || targetAt === null || !(sourceAt > targetAt))) {
        return { carried: false, reason: sourceAt === null || targetAt === null
          ? "the new profile already holds a different version of this conversation, and which is newer can't be told"
          : "the new profile already holds a version of this conversation at least as new" };
      }
      if (!before || !await unchanged()) return { carried: false, reason: "the new profile's copy of this conversation changed while it was being compared" };
      const at = (req.now ?? Date.now)(); backup = carryBackupName(name, at); backupFolder = join(toDir, carryBackupName(sid, at));   // one time for both: they are one version
      targetStamp = { size: before.size, mtimeMs: before.mtimeMs };
    }
    else if (!await unchanged()) return { carried: false, reason: "the new profile's copy of this conversation changed while it was being compared" };
    replacedOlderCopy = true;
  }

  const folderBytes = await treeBytes(join(fromDir, sid));
  const needed = sourceSize + folderBytes + SPACE_MARGIN;
  try {
    await mkdir(toDir, { recursive: true });
    const free = await (req.freeBytes ?? defaultFreeBytes)(toDir);
    if (free < needed) return { carried: false, reason: `not enough free space (${needed} bytes needed, ${free} free)` };
  } catch (err) {
    return { carried: false, reason: `the new profile's folder is not usable: ${(err as Error).message}` };
  }

  const tag = `.carry-${process.pid}-${Math.floor(started)}`;
  const tmpFile = join(toDir, `.${name}${tag}`);
  const tmpFolder = join(toDir, `.${sid}${tag}`);
  // M-3629 (#4408 review): replacing another history, the target's transcript AND its session folder are moved aside
  // whole (never merged into), and both are put back if the source can't take their place.
  const evidence = req.recordSource ? await stat(source, { bigint: true }).catch(() => null) : null;
  const moved = { file: false, folder: false, placedFolder: false };
  try {
    // A copy-on-write clone where the filesystem has one (btrfs, xfs, APFS), a plain copy elsewhere.
    await copyFile(source, tmpFile, fsConstants.COPYFILE_FICLONE);
    const sourceFolder = await sizeOf(join(fromDir, sid)) !== null;
    if (sourceFolder) await cp(join(fromDir, sid), tmpFolder, { recursive: true, errorOnExist: false, force: true });
    if (backup && backupFolder) {
      // Fenced: the target must be as it was when its last turn was read — a turn written since (the new profile in
      // use meanwhile) stops the carry, and the target stays as it is.
      const st = await stat(target).catch(() => null);
      if (!st || !targetStamp || st.size !== targetStamp.size || st.mtimeMs !== targetStamp.mtimeMs) {
        throw new Error("the new profile's copy of this conversation changed during the carry");
      }
      await rename(target, join(toDir, backup)); moved.file = true;
      if (await sizeOf(join(toDir, sid)) !== null) { await rename(join(toDir, sid), backupFolder); moved.folder = true; }
      // The session's folder first, so the transcript never appears before the files it refers to.
      if (sourceFolder) { await rename(tmpFolder, join(toDir, sid)); moved.placedFolder = true; }
    } else if (sourceFolder) {
      if (await sizeOf(join(toDir, sid)) === null) await rename(tmpFolder, join(toDir, sid));
      else {
        // Switching back: the folder is there already. It takes the copy's files; its own extra files stay.
        await cp(tmpFolder, join(toDir, sid), { recursive: true, errorOnExist: false, force: true });
        await rm(tmpFolder, { recursive: true, force: true });
      }
    }
    const staged = req.onTranscriptPlaced ? await stat(tmpFile) : undefined;
    await rename(tmpFile, target);
    if (staged) req.onTranscriptPlaced?.({ path: target, ino: staged.ino, size: staged.size });
  } catch (err) {
    // Never lose either: what was moved aside goes back, what was placed comes out.
    if (backup && backupFolder) {
      if (moved.placedFolder) await rm(join(toDir, sid), { recursive: true, force: true }).catch(() => undefined);
      if (moved.folder) await rename(backupFolder, join(toDir, sid)).catch(() => undefined);
      if (moved.file && await sizeOf(target) === null) await rename(join(toDir, backup), target).catch(() => undefined);
    }
    await rm(tmpFile, { force: true }).catch(() => undefined);
    await rm(tmpFolder, { recursive: true, force: true }).catch(() => undefined);
    return { carried: false, reason: `copy failed: ${(err as Error).message}` };
  }

  // Newest in its folder, so `--continue` picks it — even past another transcript dated ahead of this clock.
  const now = (req.now ?? Date.now)();
  const mtime = Math.max(now, (await newestOtherTranscript(toDir, name)) + 1_000);
  try { await utimes(target, mtime / 1000, mtime / 1000); } catch (err) {
    return { carried: false, reason: `could not date the copy as the newest: ${(err as Error).message}` };
  }

  if (backup && req.sourceIsOwn) await pruneBackups(toDir, sid);
  if (evidence && req.recordSource) {
    try { await req.recordSource(source, key, sid, evidence); }
    catch { /* A missing receipt keeps the transcript out of cleanup. Carry still succeeded. */ }
  }

  // `/rewind` reaches edits from before the switch: the session's file history, merged, never overwriting. Best effort.
  await cp(join(req.fromConfigDir, "file-history", sid), join(req.toConfigDir, "file-history", sid), { recursive: true, errorOnExist: false, force: false })
    .catch(() => undefined);

  return { carried: true, sessionId: sid, bytes: sourceSize + folderBytes, ms: Math.round(performance.now() - started), replacedOlderCopy, ...(backup ? { backedUp: backup } : {}),
    ...(moved.folder && backupFolder ? { backedUpFolder: basename(backupFolder) } : {}) };
}
