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
import { copyFile, cp, link, lstat, mkdir, open, readdir, rename, rm, stat, statfs, unlink, utimes } from "node:fs/promises";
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
/** When these were moved aside (ms, oldest first). Only names that carryBackupName gives: whatever else somebody put beside them is not AgEnD's. */
async function backupTimes(dir: string, base: string): Promise<number[]> {
  const at = (n: string) => Date.parse(n.slice(`${base}.agend-backup-`.length).replace(/T(\d\d)-(\d\d)-(\d\d)-(\d{3}Z)$/, "T$1:$2:$3.$4"));
  return (await readdir(dir).catch(() => [])).filter((n) => n.startsWith(`${base}.agend-backup-`) && Number.isFinite(at(n)) && n === carryBackupName(base, at(n))).map(at).sort((x, y) => x - y);
}
/** `made`: the one this copy has just moved aside. It is never one of the old ones. */
async function pruneBackups(dir: string, sid: string, made: number): Promise<void> {
  try {
    const name = `${sid}.jsonl`, versions = await backupTimes(dir, name), old = versions.slice(0, -KEEP_BACKUPS).filter((v) => v !== made), remove = (base: string, at: number) => rm(join(dir, carryBackupName(base, at)), { recursive: true, force: true });
    // A folder belongs to the version it was moved aside with. AgEnD 2.5.1 named it a moment later than its transcript.
    for (const at of await backupTimes(dir, sid)) { const of = versions.filter((v) => v <= at).at(-1); if (versions.length && (of === undefined || old.includes(of))) await remove(sid, at); }
    for (const at of old) await remove(name, at);
  } catch { /* one too many is no harm */ }
}

/** M-5980: an earlier state of a conversation that a copy took the place of. Its size is in the name: with another one, somebody has written to it since. */
const olderName = (name: string, at: number, size: number) => `${carryBackupName(name, at).replace(".agend-backup-", ".agend-older-")}-${size}`;
/** Puts what only `theirs` has into the staged folder. False: something in it is no earlier state of ours, so it is a version of its own. */
async function takeIn(theirs: string, staged: string): Promise<boolean> {
  for (const e of await readdir(theirs, { withFileTypes: true })) {
    const from = join(theirs, e.name), to = join(staged, e.name), mine = await lstat(to).catch(() => null);
    if (!mine) await cp(from, to, { recursive: true, errorOnExist: true, force: false });
    else if (e.isDirectory() && mine.isDirectory()) { if (!await takeIn(from, to)) return false; }
    else if (!e.isFile() || !mine.isFile() || !await isOlderCopy(from, (await stat(from)).size, to, mine.size)) return false;
  }
  return true;
}
/** Anything in this folder written at `since` or later. Some drives keep times to two seconds only. */
async function writtenSince(dir: string, since: number): Promise<boolean> {
  for (const e of await readdir(dir, { withFileTypes: true })) { const p = join(dir, e.name); if ((await lstat(p)).mtimeMs >= since - 2_000 || e.isDirectory() && await writtenSince(p, since)) return true; }
  return false;
}
/**
 * M-5980: removes the earlier states that copies before this start have set aside under this account. One that somebody has written to
 * since is a version of its own, and is kept as those are. Best effort: what can't be told stays for the next start.
 */
export async function dropOlderCopies(configDir: string, workingDirectory: string, sid: string): Promise<void> {
  if (!SESSION_ID.test(sid)) return;
  const dir = join(configDir, "projects", claudeProjectKey(workingDirectory)), name = `${sid}.jsonl`, names = await readdir(dir).catch(() => [] as string[]);
  const ends = new Set(names.flatMap((n) => [name, sid].flatMap((base) => n.startsWith(`${base}.agend-older-`) ? [n.slice(base.length)] : [])));
  for (const end of ends) try {
    const [, day, time, ms, size] = /^\.agend-older-(\d{4}-\d\d-\d\d)T(\d\d-\d\d-\d\d)-(\d{3})Z-(\d+)$/.exec(end) ?? [], at = Date.parse(`${day}T${time?.replace(/-/g, ":")}.${ms}Z`);
    if (!Number.isFinite(at)) continue;
    const file = join(dir, name + end), folder = join(dir, sid + end), hasFile = names.includes(name + end), hasFolder = names.includes(sid + end);
    if ((!hasFile || (await lstat(file)).size === Number(size)) && (!hasFolder || !await writtenSince(folder, at))) { if (hasFolder) await rm(folder, { recursive: true, force: true }); if (hasFile) await unlink(file); continue; }
    const as = Math.max(at, ...[...await backupTimes(dir, name), ...await backupTimes(dir, sid)].map((x) => x + 1));
    if (hasFolder) await rename(folder, join(dir, carryBackupName(sid, as))); if (hasFile) await rename(file, join(dir, carryBackupName(name, as)));
  } catch { /* next time */ }
}
const CHANGED = "the new profile's copy of this conversation changed during the carry", NO_LINKS = ["EPERM", "ENOSYS", "ENOTSUP", "EOPNOTSUPP", "EMLINK", "EXDEV"];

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

  // #4408 review: the target as it is BEFORE anything of it is read, or that there is none. Every decision below is about this, and it must
  // still be so after the reads, before its folder is touched and at the swap: else a turn written meanwhile could lose to an older source.
  const before = await stat(target).catch(() => null);
  const unchanged = async () => { const st = await stat(target).catch(() => null);
    return before ? !!st && st.size === before.size && st.mtimeMs === before.mtimeMs : !st; };
  let another = false;   // what stands there is a version of its own, not an earlier state of this one
  if (before) {
    if (!await isOlderCopy(target, before.size, source, sourceSize).catch(() => false)) {
      // M-3629: another history of this conversation (each profile went on with it). The source goes over it only when
      // its last turn is later; the target's copy is then kept beside it, never lost. Newer, the same, or unknown: refused.
      const [sourceAt, targetAt] = await Promise.all([lastTurnAt(source).catch(() => null), lastTurnAt(target).catch(() => null)]);
      if (!req.sourceIsOwn && (sourceAt === null || targetAt === null || !(sourceAt > targetAt))) {
        return { carried: false, reason: sourceAt === null || targetAt === null
          ? "the new profile already holds a different version of this conversation, and which is newer can't be told"
          : "the new profile already holds a version of this conversation at least as new" };
      }
      if (!await unchanged()) return { carried: false, reason: "the new profile's copy of this conversation changed while it was being compared" };
      another = true;
    }
    else if (!await unchanged()) return { carried: false, reason: "the new profile's copy of this conversation changed while it was being compared" };
  }

  const folderBytes = await treeBytes(join(fromDir, sid));
  const folder = join(toDir, sid), needed = sourceSize + folderBytes + (another ? 0 : await treeBytes(folder)) + SPACE_MARGIN;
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
  const evidence = req.recordSource ? await stat(source, { bigint: true }).catch(() => null) : null;
  let kept = { file: "", folder: "", at: 0 }, keptFolder = false;
  // M-5980: fail closed. The source stays as it is until all of this is through, so nothing ever has to be put back: every step that changes
  // something in the account is one rename or link, refuses where something else stands, and removes nothing. If one can't be
  // done, somebody else is writing there: it stops, every file stays where it is, and the next start tries again.
  try {
    const since = (req.now ?? Date.now)();
    // A copy-on-write clone where the filesystem has one (btrfs, xfs, APFS), a plain copy elsewhere.
    await copyFile(source, tmpFile, fsConstants.COPYFILE_FICLONE);
    if (await sizeOf(join(fromDir, sid)) !== null) await cp(join(fromDir, sid), tmpFolder, { recursive: true, errorOnExist: false, force: true });
    // Switching back, the folder there has files of its own: they come along.
    if (!another && await sizeOf(folder) !== null) { await mkdir(tmpFolder, { recursive: true }); another = !await takeIn(folder, tmpFolder); }
    // One time for both: they are one version. Later than any kept one, also after the clock was set back: the names say which is the newest.
    let at = another ? Math.max(since, ...[...await backupTimes(toDir, name), ...await backupTimes(toDir, sid)].map((x) => x + 1)) : since;
    const named = (base: string) => join(toDir, another ? carryBackupName(base, at) : olderName(base, at, before?.size ?? 0));
    while (await sizeOf(named(name)) !== null || await sizeOf(named(sid)) !== null) at++;
    kept = { file: named(name), folder: named(sid), at };

    if (!await unchanged()) throw new Error(CHANGED);
    if (before) { await rename(target, kept.file); const st = await lstat(kept.file); if (st.size !== before.size || st.mtimeMs !== before.mtimeMs) throw new Error(CHANGED); }
    if (await sizeOf(folder) !== null) { await rename(folder, kept.folder); keptFolder = true; }
    // The session's folder first, so the transcript never appears before the files it refers to.
    if (await sizeOf(tmpFolder) !== null) await rename(tmpFolder, folder);
    const staged = req.onTranscriptPlaced ? await stat(tmpFile) : undefined;
    await link(tmpFile, target).catch(async (err: NodeJS.ErrnoException) => {
      if (!NO_LINKS.includes(err.code ?? "")) throw err.code === "EEXIST" ? new Error(CHANGED) : err;
      await copyFile(tmpFile, target, fsConstants.COPYFILE_EXCL);   // a drive without links
    });
    if (staged) req.onTranscriptPlaced?.({ path: target, ino: (await stat(target)).ino, size: staged.size });
  } catch (err) {
    return { carried: false, reason: `copy failed: ${(err as Error).message}` };
  } finally {
    for (const own of [tmpFile, tmpFolder]) await rm(own, { recursive: true, force: true }).catch(() => undefined);
  }

  // Newest in its folder, so `--continue` picks it — even past another transcript dated ahead of this clock.
  const now = (req.now ?? Date.now)();
  const mtime = Math.max(now, (await newestOtherTranscript(toDir, name)) + 1_000);
  try { await utimes(target, mtime / 1000, mtime / 1000); } catch (err) {
    return { carried: false, reason: `could not date the copy as the newest: ${(err as Error).message}` };
  }

  if (another && req.sourceIsOwn) await pruneBackups(toDir, sid, kept.at);
  if (evidence && req.recordSource) {
    try { await req.recordSource(source, key, sid, evidence); }
    catch { /* A missing receipt keeps the transcript out of cleanup. Carry still succeeded. */ }
  }

  // `/rewind` reaches edits from before the switch: the session's file history, merged, never overwriting. Best effort.
  await cp(join(req.fromConfigDir, "file-history", sid), join(req.toConfigDir, "file-history", sid), { recursive: true, errorOnExist: false, force: false })
    .catch(() => undefined);

  return { carried: true, sessionId: sid, bytes: sourceSize + folderBytes, ms: Math.round(performance.now() - started), replacedOlderCopy: !!before, ...(another && before ? { backedUp: basename(kept.file) } : {}),
    ...(another && keptFolder ? { backedUpFolder: basename(kept.folder) } : {}) };
}
