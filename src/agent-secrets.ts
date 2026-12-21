/**
 * M-4302 (docs/design/agent-secrets.md §1): a secret a person gives an agent — a private file in the agent's working
 * folder, `.agend-secrets/<name>`, and nothing anywhere else. This module is the only writer; callers decide who may ask
 * (web-api.ts: a web-verified admin) and tell the agent the one line below.
 *
 * - **Folder:** `<working folder>/.agend-secrets`, AgEnD's own: made here 0700 with a marker file, and refused when it
 *   is anything else — a symlink, someone else's, without the marker, or open to group or others (a WSL folder on
 *   /mnt/c shows 0777: refused). Its `.gitignore` holds `*` on every write (written again when it does not), so a working
 *   folder that is a git repo never commits a secret. The name keeps "secret": the workspace viewer hides any path part
 *   holding it (workspace-file-policy.ts) — the only rule keeping a value out of Files / Changes / Follow.
 * - **Name:** `SECRET_NAME` — never a dotfile, never more than the last part of `.agend-secrets/<name>`.
 * - **Value:** 1–4000 characters (Discord's modal limit: every surface takes the same values), well-formed, no NUL.
 *   Kept exactly as given: nothing trimmed, no newline added.
 * - **Write:** a fresh temp file (O_EXCL | O_NOFOLLOW, 0600), fsynced, then linked into place (a new name: a link
 *   never replaces, so two saves never both win) or renamed over the old one (`replace`). Neither follows a symlink. The
 *   file in place must then be a regular, owner-only file, or it is removed and the save fails. Temp files left by a
 *   save that died are removed after an hour.
 * - **Errors:** a fixed code, never the value or a filesystem message.
 */
import { constants as fsConstants } from "node:fs";
import { link, lstat, mkdir, open, readdir, readFile, rename, unlink } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { getLocale } from "./locale.js";

export const SECRET_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
export const SECRET_VALUE_MAX = 4000;
export const SECRETS_DIR = ".agend-secrets";
/** Made with the folder: a folder without it was not made by AgEnD and is never written to. */
export const SECRETS_MARKER = ".agend-folder";
const GITIGNORE = ".gitignore";
const GITIGNORE_TEXT = "*\n";
const TEMP = /^\.[A-Za-z0-9][A-Za-z0-9._-]{0,63}\.[0-9a-f]{16}\.tmp$/;
const TEMP_STALE_MS = 60 * 60 * 1000;

export type AgentSecretProblem = "invalid_name" | "invalid_value" | "exists" | "not_found" | "folder" | "write" | "refused" | "limit";
export class AgentSecretError extends Error {
  constructor(readonly code: AgentSecretProblem) { super(code); }
}

const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
export function validSecretName(name: unknown): name is string {
  return typeof name === "string" && SECRET_NAME.test(name);
}
/** Fleet IDs can include Unicode letters. Never use this predicate for the secret's own name. */
export function validSecretInstance(instance: unknown): instance is string {
  return typeof instance === "string" && /^[\p{L}0-9][\p{L}\p{M}0-9._-]{0,127}$/u.test(instance);
}
export function validSecretValue(value: unknown): value is string {
  if (typeof value !== "string" || value.length === 0 || value.includes("\0") || LONE_SURROGATE.test(value)) return false;
  let n = 0;
  for (const _ of value) if (++n > SECRET_VALUE_MAX) return false;
  return true;
}

const ownUid = (): number | null => (typeof process.getuid === "function" ? process.getuid() : null);
/** A stat that is this user's and open to no one else (exported for its test: a loose mode cannot be made on every disk). */
export const ownerOnly = (st: { uid: number; mode: number }, uid: number | null = ownUid()): boolean => (uid === null || st.uid === uid) && (st.mode & 0o077) === 0;

/** A new file at `path` holding `data`, 0600, never through a link; false when the name is taken. */
async function writeNew(path: string, data: string): Promise<boolean> {
  let fh;
  try { fh = await open(path, fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_NOFOLLOW, 0o600); }
  catch (err) { if ((err as NodeJS.ErrnoException).code === "EEXIST") return false; throw new AgentSecretError("write"); }
  try { await fh.writeFile(data, "utf8"); await fh.sync(); }
  catch { await fh.close().catch(() => {}); await unlink(path).catch(() => {}); throw new AgentSecretError("write"); }
  await fh.close().catch(() => {});
  return true;
}

/** `<root>/.agend-secrets`, checked (made, with its marker, when `create` and missing); null when missing. */
async function secretsFolder(root: string, create: boolean): Promise<string | null> {
  const dir = join(root, SECRETS_DIR);
  let st = await lstat(dir).catch(() => null);
  if (!st) {
    if (!create) return null;
    try {
      await mkdir(dir, { mode: 0o700 });
      await writeNew(join(dir, SECRETS_MARKER), "");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw new AgentSecretError("folder");
    }
    st = await lstat(dir).catch(() => null);
  }
  if (!st || st.isSymbolicLink() || !st.isDirectory() || !ownerOnly(st)) throw new AgentSecretError("folder");
  const marker = await lstat(join(dir, SECRETS_MARKER)).catch(() => null);
  if (!marker || !marker.isFile()) throw new AgentSecretError("folder");
  return dir;
}

/** `.gitignore` holds exactly `*`; anything else (or nothing) is written again, by rename. */
async function ensureGitignore(dir: string): Promise<void> {
  const at = join(dir, GITIGNORE);
  const st = await lstat(at).catch(() => null);
  if (st?.isFile() && (await readFile(at, "utf8").catch(() => null)) === GITIGNORE_TEXT) return;
  if (st?.isDirectory()) throw new AgentSecretError("folder");
  const temp = join(dir, `.gitignore.${randomBytes(8).toString("hex")}.tmp`);
  if (!(await writeNew(temp, GITIGNORE_TEXT))) throw new AgentSecretError("folder");
  await rename(temp, at).catch(async () => { await unlink(temp).catch(() => {}); throw new AgentSecretError("folder"); });
}

/** Temp files a save that died left behind, older than an hour. */
async function sweepTemps(dir: string, now = Date.now()): Promise<void> {
  for (const entry of await readdir(dir).catch(() => [] as string[])) {
    if (!TEMP.test(entry) && !/^\.gitignore\.[0-9a-f]{16}\.tmp$/.test(entry)) continue;
    const st = await lstat(join(dir, entry)).catch(() => null);
    if (st?.isFile() && now - st.mtimeMs > TEMP_STALE_MS) await unlink(join(dir, entry)).catch(() => {});
  }
}

/** §1: save `value` as `<root>/.agend-secrets/<name>`. `root` is the agent's folder, already a realpath (workspaceRoot). */
export async function saveAgentSecret(root: string, name: unknown, value: unknown, opts: { replace?: boolean } = {}): Promise<{ name: string; path: string }> {
  if (!validSecretName(name)) throw new AgentSecretError("invalid_name");
  if (!validSecretValue(value)) throw new AgentSecretError("invalid_value");
  const dir = (await secretsFolder(root, true))!;
  await ensureGitignore(dir);
  await sweepTemps(dir);
  const path = join(dir, name);
  const temp = join(dir, `.${name}.${randomBytes(8).toString("hex")}.tmp`);
  if (!(await writeNew(temp, value))) throw new AgentSecretError("write");
  try {
    if (opts.replace) {
      const there = await lstat(path).catch(() => null);
      if (there?.isDirectory()) throw new AgentSecretError("write");
      await rename(temp, path).catch(() => { throw new AgentSecretError("write"); });
    } else {
      const linked = await link(temp, path).then(() => "ok" as const, (err: NodeJS.ErrnoException) => err.code === "EEXIST" ? "exists" as const
        : err.code === "EPERM" || err.code === "ENOTSUP" || err.code === "EOPNOTSUPP" ? "no_links" as const : "failed" as const);
      if (linked === "exists") throw new AgentSecretError("exists");
      if (linked === "failed") throw new AgentSecretError("write");
      if (linked === "no_links") {
        // A filesystem without hard links: look, then rename (a save racing this one in the same instant may replace it).
        if (await lstat(path).catch(() => null)) throw new AgentSecretError("exists");
        await rename(temp, path).catch(() => { throw new AgentSecretError("write"); });
      } else await unlink(temp).catch(() => {});
    }
  } catch (err) {
    await unlink(temp).catch(() => {});
    throw err instanceof AgentSecretError ? err : new AgentSecretError("write");
  }
  // The file in place must be a regular, owner-only file of ours; anything else is taken back (fail closed).
  const st = await lstat(path).catch(() => null);
  if (!st || !st.isFile() || !ownerOnly(st)) {
    if (st && !st.isDirectory()) await unlink(path).catch(() => {});
    throw new AgentSecretError("write");
  }
  return { name, path };
}

/** The names saved for an agent, by name, with when each was saved. Values are never read; dotfiles and temps skipped. */
export async function listAgentSecrets(root: string): Promise<{ name: string; savedAt: string }[]> {
  const dir = await secretsFolder(root, false).catch(() => null);
  if (!dir) return [];
  const out: { name: string; savedAt: string }[] = [];
  for (const entry of await readdir(dir).catch(() => [] as string[])) {
    if (!SECRET_NAME.test(entry)) continue;
    const st = await lstat(join(dir, entry)).catch(() => null);
    if (st?.isFile()) out.push({ name: entry, savedAt: st.mtime.toISOString() });
  }
  return out.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

/** Remove `.agend-secrets/<name>`: a file (or a link put there) — never a directory, a dotfile or a temp. */
export async function deleteAgentSecret(root: string, name: unknown): Promise<void> {
  if (!validSecretName(name)) throw new AgentSecretError("invalid_name");
  const dir = await secretsFolder(root, false);
  if (!dir) throw new AgentSecretError("not_found");
  const path = join(dir, name);
  const st = await lstat(path).catch(() => null);
  if (!st || st.isDirectory()) throw new AgentSecretError("not_found");
  await unlink(path).catch(() => { throw new AgentSecretError("write"); });
}

/** A path as one shell word in single quotes (a `'` in it closed, escaped and reopened). */
export function shellQuoted(path: string): string { return `'${path.replace(/'/g, `'\\''`)}'`; }
/** The one line the agent is given (§1): its name and path, never the value. */
export function agentSecretSavedLine(person: string, name: string, level: "secret" | "top_secret", asked = false): string {
  if (getLocale() === "zh-TW") {
    return `🔒 ${person}${asked ? "回覆了你的索取，" : ""}已為你儲存「${name}」（${level === "top_secret" ? "極機密" : "機密"}）。用 agend secret list 查看欄位，再用 agend secret exec --env VAR=${name}.<field> -- cmd。請勿印出內容。`;
  }
  const policy = level === "top_secret" ? "top secret" : "secret";
  return `🔒 ${person} saved "${name}" (${policy}) ${asked ? "for your request" : "for you"}. Use agend secret list to see the fields, then agend secret exec --env VAR=${name}.<field> -- cmd. Do not print values.`;
}
export function agentSecretDeletedLine(person: string, name: string): string {
  return `🔒 ${person} deleted the secret "${name}".`;
}
