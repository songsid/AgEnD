import { randomBytes } from "node:crypto";
import {
  closeSync, constants, fstatSync, fsyncSync, linkSync, lstatSync, mkdirSync, openSync,
  readSync, renameSync, unlinkSync, writeFileSync, type Stats,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { AgentSecretError, ownerOnly, SECRETS_MARKER } from "./agent-secrets.js";

export function fileMissing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === "ENOENT";
}

export function checkedSecretPath(path: string, kind: "directory" | "file"): Stats | null {
  const st = lstatSync(path, { throwIfNoEntry: false });
  if (!st) return null;
  if (!ownerOnly(st) || (kind === "directory" ? !st.isDirectory() : !st.isFile() || st.nlink !== 1)) {
    throw new AgentSecretError("folder");
  }
  return st;
}

export function readSecretBytes(path: string, maxBytes: number): Buffer | null {
  const before = checkedSecretPath(path, "file");
  if (!before) return null;
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || !ownerOnly(st) || st.nlink !== 1 || st.dev !== before.dev || st.ino !== before.ino || st.size > maxBytes) {
      throw new AgentSecretError("folder");
    }
    const bytes = Buffer.allocUnsafe(st.size + 1);
    let length = 0;
    while (length < bytes.length) {
      const count = readSync(fd, bytes, length, bytes.length - length, null);
      if (!count) break;
      length += count;
    }
    if (length !== st.size) {
      bytes.fill(0);
      throw new AgentSecretError("folder");
    }
    return bytes.subarray(0, length);
  } finally { closeSync(fd); }
}

export function syncSecretDirectory(dir: string): void {
  const fd = openSync(dir, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try { fsyncSync(fd); } finally { closeSync(fd); }
}

/** Creates the directory only when requested. An existing directory must have AgEnD's empty marker. */
export function secretDirectory(path: string, create: boolean): boolean {
  if (!checkedSecretPath(path, "directory")) {
    if (!create) return false;
    let made = false;
    try { mkdirSync(path, { mode: 0o700 }); made = true; }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
    if (made) {
      writeSecretBytes(join(path, SECRETS_MARKER), Buffer.alloc(0), false);
      syncSecretDirectory(dirname(path));
    }
  }
  if (!checkedSecretPath(path, "directory") || readSecretBytes(join(path, SECRETS_MARKER), 0) === null) {
    throw new AgentSecretError("folder");
  }
  return true;
}

/** Publishes a complete owner-only file. Creation uses hard linking so a competing writer can't replace it. */
export function writeSecretBytes(path: string, bytes: Buffer, replace: boolean): void {
  const dir = dirname(path);
  const temp = join(dir, `.${basename(path)}.${randomBytes(12).toString("hex")}.tmp`);
  const fd = openSync(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try {
    try { writeFileSync(fd, bytes); fsyncSync(fd); } finally { closeSync(fd); }
    if (replace) {
      checkedSecretPath(path, "file");
      renameSync(temp, path);
    } else {
      linkSync(temp, path);
      unlinkSync(temp);
    }
    syncSecretDirectory(dir);
  } finally {
    try { unlinkSync(temp); } catch (error) { if (!fileMissing(error)) throw error; }
  }
}
