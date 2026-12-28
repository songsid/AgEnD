import { closeSync, constants, fsyncSync, fstatSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { claudeSafeguardError, type ClaudeSafeguardError } from "./claude-safeguards.js";
import { isClaudeMainRecord } from "./claude-model-observation.js";

export interface SafeguardHold extends ClaudeSafeguardError {
  paneOnly?: true;
  retryHash?: string;
  backup?: string;
}

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const holdFile = (dir: string) => join(dir, "claude-safeguard-stop.json");
export const promptDigest = (wire: string) => createHash("sha256").update(wire).digest("hex");

function writePrivate(path: string, data: string | Buffer): void {
  const fd = openSync(path, "wx", 0o600);
  try { writeFileSync(fd, data); fsyncSync(fd); } finally { closeSync(fd); }
}

export function saveSafeguardHold(dir: string, hold: SafeguardHold | null): void {
  const path = holdFile(dir);
  if (!hold) { unlinkSync(path); return; }
  const tmp = path + "." + randomUUID();
  writePrivate(tmp, JSON.stringify(hold));
  renameSync(tmp, path);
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
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > 128 * 1024 * 1024) throw Error("Unsafe transcript");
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

// Only our UUID-UUID files count. Always keep the just-verified backup,
// even on a filesystem with coarse timestamps or after a clock correction.
function pruneSafeguardBackups(folder: string, newest: string): void {
  const older = readdirSync(folder).flatMap(name => {
    const path = join(folder, name);
    if (path === newest || name.length !== 79 || name[36] !== "-" || !name.endsWith(".jsonl") ||
        !uuid.test(name.slice(0, 36)) || !uuid.test(name.slice(37, 73))) return [];
    const stat = lstatSync(path);
    return stat.isFile() && stat.nlink === 1 ? [{ path, time: stat.mtimeMs }] : [];
  });
  older.sort((a, b) => b.time - a.time || b.path.localeCompare(a.path));
  for (const entry of older.slice(4)) unlinkSync(entry.path);
}

export function cutSafeguardTurn(dir: string, before: SafeguardTurn, hold: SafeguardHold): string {
  const { path, bytes, boundary } = stoppedSafeguardTurn(dir, before, hold);
  const folder = join(dir, "safeguard-backups");
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  if (realpathSync(folder) !== resolve(folder)) throw Error("Unsafe backup folder");
  const backup = join(folder, hold.session + "-" + randomUUID() + ".jsonl");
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
    pruneSafeguardBackups(folder, backup);
    saveSafeguardHold(dir, { ...hold, backup });
    renameSync(tmp, path);
  } catch (error) {
    unlinkSync(tmp);
    throw error;
  }
  return backup;
}
