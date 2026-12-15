import { randomBytes } from "node:crypto";
import {
  closeSync, constants, fstatSync, fsyncSync, linkSync, lstatSync, mkdirSync, openSync, readdirSync,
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
  return readChecked(path, maxBytes, before);
}

const sameFile = (st: Stats | undefined, before: Stats): st is Stats =>
  !!st && st.isFile() && ownerOnly(st) && st.dev === before.dev && st.ino === before.ino;

/** Only for the Fleet key inside its already verified directory. The publisher can
 * die between link and unlink. No other extra link is safe to remove or read. */
export function readAgentSecretKey(dir: string): Buffer | null {
  const path = join(dir, "agent-secrets.key");
  const before = lstatSync(path, { throwIfNoEntry: false });
  if (!before) return null;
  if (!before.isFile() || !ownerOnly(before) || before.size !== 32 || (before.nlink !== 1 && before.nlink !== 2)) {
    throw new AgentSecretError("folder");
  }
  return readChecked(path, 32, before);
}

function readChecked(path: string, maxBytes: number, before: Stats): Buffer {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (before.nlink === 2) {
      const dir = dirname(path);
      const opened = fstatSync(fd);
      if (!sameFile(opened, before) || opened.size !== before.size) throw new AgentSecretError("folder");
      for (const name of readdirSync(dir)) {
        if (!/^\.agent-secrets\.key\.[0-9a-f]{24}\.tmp$/.test(name)) continue;
        const temp = join(dir, name);
        const candidate = lstatSync(temp, { throwIfNoEntry: false });
        if (!sameFile(candidate, before)) continue;
        if (candidate.nlink !== 2 || !sameFile(lstatSync(path), before)) throw new AgentSecretError("folder");
        // The publisher or another reader may have just finished this step.
        try { unlinkSync(temp); } catch (error) { if (!fileMissing(error)) throw error; }
        syncSecretDirectory(dir);
        break;
      }
      if (!sameFile(checkedSecretPath(path, "file") ?? undefined, before)) throw new AgentSecretError("folder");
    }
    const st = fstatSync(fd);
    if (!sameFile(st, before) || st.nlink !== 1 || st.size !== before.size || st.size > maxBytes) {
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
  } else if (leftoverFolder(path)) {
    if (!create) return false;   // a read finds nothing there yet; only a write finishes it
    try { writeSecretBytes(join(path, SECRETS_MARKER), Buffer.alloc(0), false); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
  }
  if (!checkedSecretPath(path, "directory") || readSecretBytes(join(path, SECRETS_MARKER), 0) === null) {
    throw new AgentSecretError("folder");
  }
  return true;
}

/**
 * M-4540 (Neon audit #3): a create that died between mkdir and its marker left an owner-only folder with nothing in it
 * (at most that marker's own temp file). Only such a folder is read as not there yet and gets its marker on the next
 * write; one holding anything else is never adopted (it stays an error).
 */
function leftoverFolder(path: string): boolean {
  if (checkedSecretPath(join(path, SECRETS_MARKER), "file")) return false;
  const temp = new RegExp(`^\\.${SECRETS_MARKER.replace(/[.]/g, "\\.")}\\.[0-9a-f]{24}\\.tmp$`);
  return readdirSync(path).every((name) => temp.test(name));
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
      try { unlinkSync(temp); } catch (error) { if (!fileMissing(error)) throw error; }
    }
    syncSecretDirectory(dir);
  } finally {
    try { unlinkSync(temp); } catch (error) { if (!fileMissing(error)) throw error; }
  }
}
