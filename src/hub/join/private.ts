/** Flush the file and every private ancestor through home before trust, remote push or ACK. Retry repeats required flushes. */
import { closeSync, constants, fsyncSync, lstatSync, openSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { atomicWriteFileSync } from "../../atomic-write.js";
import { ensurePrivateDirectory, privatePath } from "../private-files.js";

export function syncJoinPrivate(home: string, suffix: string): void {
  const path = privatePath(home, suffix), file = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try { fsyncSync(file); } finally { closeSync(file); }
  for (let directory = dirname(suffix); ; directory = dirname(directory)) {
    const parent = openSync(privatePath(home, directory, true), constants.O_RDONLY | constants.O_NOFOLLOW);
    try { fsyncSync(parent); } finally { closeSync(parent); }
    if (directory === ".") break;
  }
}
/** M-5474: the version of each record that a read of this process has flushed, by path. */
const flushedForRead = new Map<string, string>();
/** The file by identity, size and times (AgEnD replaces a record, never edits it), and the folders that lead to it by identity. */
function recordVersion(home: string, suffix: string): string {
  const file = lstatSync(privatePath(home, suffix), { bigint: true });
  const version = [file.dev, file.ino, file.size, file.mtimeNs, file.ctimeNs];
  for (let directory = dirname(suffix); ; directory = dirname(directory)) {
    const parent = lstatSync(join(home, directory), { bigint: true }); version.push(parent.dev, parent.ino);
    if (directory === ".") return version.join(":");
  }
}
/**
 * M-5474: for reads. A record may be there from a write whose flush failed, so the first read of each version flushes it
 * and nothing trusts it before that succeeds. Later reads of the same version have nothing left to flush. The version is
 * taken before the flush: a record replaced meanwhile counts as new. A failed flush, a write or a restart starts over.
 */
export function syncJoinPrivateForRead(home: string, suffix: string): void {
  const path = join(home, suffix), version = recordVersion(home, suffix);
  if (flushedForRead.get(path) === version) return;
  flushedForRead.delete(path);
  syncJoinPrivate(home, suffix);
  flushedForRead.set(path, version);
}
export function createJoinPrivate(home: string, suffix: string, value: string): void {
  flushedForRead.delete(join(home, suffix));
  ensurePrivateDirectory(home, dirname(suffix));
  const fd = openSync(join(home, suffix), constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try { writeFileSync(fd, value); fsyncSync(fd); } finally { closeSync(fd); }
  syncJoinPrivate(home, suffix);
}
export function writeJoinPrivate(home: string, suffix: string, value: string, current: () => boolean): void {
  if (!current()) throw Error("Join operation changed");
  flushedForRead.delete(join(home, suffix));
  const path = privatePath(home, suffix);
  atomicWriteFileSync(path, value, { mode: 0o600, beforeRename: () => { if (!current()) throw Error("Join operation changed"); } });
  syncJoinPrivate(home, suffix);
}
export function syncJoinDirectory(home: string, suffix: string): void {
  const dir = openSync(privatePath(home, suffix, true), constants.O_RDONLY | constants.O_NOFOLLOW);
  try { fsyncSync(dir); } finally { closeSync(dir); }
}
export function deleteJoinPrivate(home: string, suffix: string, current: () => boolean, syncDir = true): void {
  if (!current()) throw Error("Join operation changed");
  const path = privatePath(home, suffix);
  flushedForRead.delete(join(home, suffix));
  unlinkSync(path);
  if (syncDir) syncJoinDirectory(home, dirname(suffix));
}
