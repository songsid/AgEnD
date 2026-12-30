/**
 * #3153 P1: a read-only look at an agent's working directory, for the web's Files / Changes side panel.
 *
 * - **Scope:** only the agent's configured `working_directory` (realpath). Every path is resolved and must stay under
 *   it. A symlink is listed but never followed (its target is neither read nor described). `..`, absolute paths, NUL
 *   and device or FIFO files are refused. AgEnD's own state directory is never shown, even inside the folder.
 * - **Secrets:** a fixed deny-list by name (`.env*`, keys, certificates, credential and secret files, `.git`, `.ssh`,
 *   …). Such a file is listed as hidden; its contents are never read or sent, and its diff is left out.
 * - **Limits:**
 *   - a file over 1 MiB is not read;
 *   - the diff stops at 2 MiB or 500 files;
 *   - a directory lists at most 1,000 entries;
 *   - git runs with a timeout and a byte cap.
 *   Every cut is said, never silent.
 * - **git:** only read-only commands (`status`, `diff`, `ls-files`, `check-ignore`, `rev-parse`), never a pager, with
 *   `GIT_OPTIONAL_LOCKS=0` (no index refresh), and with fsmonitor, external diff and textconv switched off. Nothing in
 *   the folder is executed by this module, and nothing is written.
 *
 * Callers (web-api.ts) decide who may ask: the fleet's local admin session only.
 */
import { execFile } from "./child-process.js";
import { constants as fsConstants } from "node:fs";
import { lstat, open, readdir, realpath } from "node:fs/promises";
import { createHash } from "node:crypto";
import { basename, extname, isAbsolute, join, resolve, sep } from "node:path";
import { workspaceDiffPath } from "./ui/workspace-diff-path.js";
import { isHiddenPath } from "./workspace-file-policy.js";
export { isHiddenPath } from "./workspace-file-policy.js";

export const WORKSPACE_LIMITS = Object.freeze({
  fileBytes: 1024 * 1024,
  diffBytes: 2 * 1024 * 1024,
  diffFiles: 500,
  /** One file's share of the diff: a bigger one is listed as "too large to show" (the others still fit). */
  fileDiffBytes: 256 * 1024,
  dirEntries: 1000,
  untrackedDiffFiles: 50,
  gitTimeoutMs: 10_000,
});
const IMAGE_TYPES: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp" };
const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";

export type WorkspaceRefusal = "not_found" | "not_a_directory" | "outside" | "hidden" | "symlink" | "not_a_file" | "invalid";
export class WorkspaceError extends Error { constructor(readonly code: WorkspaceRefusal) { super(code); } }

const under = (path: string, root: string) => path === root || path.startsWith(root.endsWith(sep) ? root : root + sep);

export interface WorkspaceRoot { root: string; state: string | null }
/** The agent's folder (realpath) and AgEnD's state directory, when it is inside the folder. */
export async function workspaceRoot(workingDirectory: string, agendHome: string): Promise<WorkspaceRoot> {
  if (typeof workingDirectory !== "string" || !isAbsolute(workingDirectory)) throw new WorkspaceError("not_a_directory");
  let root: string;
  try { root = await realpath(workingDirectory); } catch { throw new WorkspaceError("not_found"); }
  const st = await lstat(root).catch(() => null);
  if (!st || !st.isDirectory()) throw new WorkspaceError("not_a_directory");
  let state: string | null = null;
  try { const s = await realpath(agendHome); if (under(s, root)) state = s; } catch { /* no state directory */ }
  return { root, state };
}

/**
 * A request's relative path → its place under the root, refused when it is not plainly inside: no absolute path, no
 * `..`, no NUL or control characters; and no part of it (or the place itself, via realpath) outside the root or in
 * AgEnD's state. `allowRoot`: the empty path is the root itself (a directory listing).
 */
export async function placeOf(ws: WorkspaceRoot, rel: unknown, allowRoot = false): Promise<{ abs: string; rel: string }> {
  if (typeof rel !== "string" || rel.length > 4096 || /[\u0000-\u001f\u007f\\]/.test(rel)) throw new WorkspaceError("invalid");
  if (rel === "" || rel === "/") { if (allowRoot) return { abs: ws.root, rel: "" }; throw new WorkspaceError("invalid"); }
  if (isAbsolute(rel) || rel.startsWith("/")) throw new WorkspaceError("outside");
  const clean = rel.replace(/\/+$/g, "");
  if (clean.split("/").some((p) => p === "" || p === "." || p === "..")) throw new WorkspaceError("outside");
  const abs = resolve(ws.root, clean);
  if (!under(abs, ws.root)) throw new WorkspaceError("outside");
  // Every parent must be a real directory under the root (a symlinked directory is never walked through).
  let at = ws.root;
  for (const part of clean.split("/").slice(0, -1)) {
    at = join(at, part);
    const st = await lstat(at).catch(() => null);
    if (!st) throw new WorkspaceError("not_found");
    if (st.isSymbolicLink()) throw new WorkspaceError("symlink");
    if (!st.isDirectory()) throw new WorkspaceError("not_a_directory");
  }
  if (ws.state && under(abs, ws.state)) throw new WorkspaceError("hidden");
  return { abs, rel: clean };
}

// ── git ──

function git(root: string, args: readonly string[], maxBytes: number): Promise<{ ok: boolean; out: Buffer; cut: boolean }> {
  return new Promise((done) => {
    const child = execFile("git", ["-C", root, "-c", "core.fsmonitor=false", "-c", "core.untrackedCache=false", "-c", "core.pager=cat",
      "-c", "diff.external=", "-c", "color.ui=false", ...args],
    { encoding: "buffer", timeout: WORKSPACE_LIMITS.gitTimeoutMs, maxBuffer: maxBytes, windowsHide: true,
      env: { ...process.env, GIT_OPTIONAL_LOCKS: "0", GIT_NO_LAZY_FETCH: "1", GIT_ALLOW_PROTOCOL: "", GIT_NO_REPLACE_OBJECTS: "1", GIT_PAGER: "cat", PAGER: "cat", GIT_TERMINAL_PROMPT: "0", GIT_CONFIG_NOSYSTEM: "1", LC_ALL: "C" } },
    (err, stdout) => {
      const out = Buffer.isBuffer(stdout) ? stdout : Buffer.alloc(0);
      const e = err as (NodeJS.ErrnoException & { code?: unknown }) | null;
      if (e && e.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") { done({ ok: true, out, cut: true }); return; }
      // `git diff --no-index` answers 1 when the files differ: that is its success.
      done({ ok: !e || (e as { code?: unknown }).code === 1, out, cut: false });
    });
    child.stdin?.end();
  });
}
/** M-5908: the files git tracks below `rel` (empty outside a repository), as paths from `root`. */
export async function trackedFiles(root: string, rel: string): Promise<Set<string>> {
  const r = await git(root, ["ls-files", "-z", "--", `:(literal)${rel}`], 1024 * 1024);
  return new Set(r.ok ? r.out.toString("utf8").split("\0").filter(Boolean) : []);
}
async function isRepo(root: string): Promise<boolean> {
  const r = await git(root, ["rev-parse", "--is-inside-work-tree"], 4096);
  return r.ok && r.out.toString("utf8").trim() === "true";
}

export interface WorkspaceChange { path: string; status: string; adds: number | null; dels: number | null; binary: boolean; hidden: boolean; untracked: boolean; tooLarge?: boolean }
interface TaskStart { code: string; sha: string | null }
export interface WorkspaceChanges {
  repo: boolean; branch: string | null; files: WorkspaceChange[]; patch: string;
  comparison?: { folder: string; workspace: string; base: string; sha: string | null; head: string | null; task: TaskStart | null; fork: string | null };
  cut: { files: boolean; bytes: boolean }; hiddenCount: number;
}

const objectId = /^(?:[\da-f]{40}|[\da-f]{64})$/;
async function revision(root: string, args: string[]): Promise<string | null> {
  const r = await git(root, args, 4096);
  const sha = r.out.toString().trim();
  return r.ok && !r.cut && objectId.test(sha) ? sha : null;
}

function commit(root: string, ref: string) {
  return revision(root, ["rev-parse", "--verify", "--end-of-options", ref + "^{commit}"]);
}
export function workspaceHead(root: string) { return commit(root, "HEAD"); }

async function branchPoint(root: string, head: string | null, name: string) {
  // Never feed revision syntax, tags, raw object IDs or options from the request to git.
  if (!name || name.length > 255 || !/^[A-Za-z0-9_][A-Za-z0-9_./-]*$/.test(name)
    || name.includes("..") || name.split("/").some(p => !p || p.startsWith(".") || p.endsWith(".") || p.endsWith(".lock"))
    || name.startsWith("refs/") && !/^refs\/(heads|remotes)\/.+/.test(name)) throw new WorkspaceError("invalid");
  if (!head) return null;
  // Exact lookup first. rev-parse alone can expand even a missing qualified name to a tag.
  const resolveBranch = async (ref: string) => {
    const oid = await revision(root, ["show-ref", "--verify", "--hash", ref]);
    return oid && commit(root, oid);
  };
  const other = name.startsWith("refs/") ? await resolveBranch(name)
    : await resolveBranch("refs/remotes/" + name) ?? await resolveBranch("refs/heads/" + name);
  return other && revision(root, ["merge-base", head, other]);
}

/** Compare one resolved commit to the working tree, including staged, unstaged and new files. */
export async function workspaceChanges(ws: WorkspaceRoot, selected = "head", start: TaskStart | null = null): Promise<WorkspaceChanges> {
  if (selected !== "head" && selected !== "task" && !selected.startsWith("ref:")) throw new WorkspaceError("invalid");
  if (!(await isRepo(ws.root))) return { repo: false, branch: null, files: [], patch: "", cut: { files: false, bytes: false }, hiddenCount: 0 };
  const [branchR, head, taskSha] = await Promise.all([
    git(ws.root, ["rev-parse", "--abbrev-ref", "HEAD"], 4096), workspaceHead(ws.root),
    start?.sha && objectId.test(start.sha) ? commit(ws.root, start.sha) : null,
  ]);
  const branch = branchR.ok ? branchR.out.toString("utf8").trim() || null : null;
  const task = start && { code: start.code, sha: taskSha };
  const fork = await branchPoint(ws.root, head, selected.startsWith("ref:") ? selected.slice(4) : "origin/main");
  const sha = selected === "head" ? head : selected === "task" ? taskSha : fork;
  if (!sha && selected !== "head") throw new WorkspaceError("invalid");
  const base = sha ?? EMPTY_TREE;
  // Distinguish worktrees without sending the host's absolute path to chat or its mirrors.
  const workspace = createHash("sha256").update(ws.root).digest("hex").slice(0, 16);
  const comparison = { folder: basename(ws.root), workspace, base: selected, sha, head, task, fork };
  // Status alone misses committed changes and lists files reverted to their starting content.
  const [tracked, other] = await Promise.all([
    git(ws.root, ["diff", "--relative", "--name-status", "-z", "--no-renames", "--no-ext-diff", "--no-textconv", base, "--", "."], 4 * 1024 * 1024),
    git(ws.root, ["ls-files", "--others", "--exclude-standard", "-z", "--", "."], 4 * 1024 * 1024),
  ]);
  if (!tracked.ok || !other.ok) throw new WorkspaceError("invalid");
  const files: WorkspaceChange[] = [];
  const parts = tracked.out.toString("utf8").split("\0").slice(0, -1);
  const entries: [string, string][] = [];
  for (let i = 0; i + 1 < parts.length; i += 2) entries.push([parts[i]!, parts[i + 1]!]);
  for (const path of other.out.toString("utf8").split("\0").slice(0, -1)) entries.push(["??", path]);
  let cutFiles = tracked.cut || other.cut;
  for (const [code, path] of entries) {
    if (files.length >= WORKSPACE_LIMITS.diffFiles) { cutFiles = true; break; }
    if (!path || (ws.state && under(resolve(ws.root, path), ws.state))) continue;
    const untracked = code === "??";
    files.push({ path, status: untracked ? "untracked" : code.includes("D") ? "deleted" : code.includes("A") ? "added" : "modified",
      adds: null, dels: null, binary: false, hidden: isHiddenPath(path), untracked });
  }
  const visibleTracked = files.filter((f) => !f.untracked && !f.hidden).map((f) => f.path);
  // Hidden files get neither hunks nor content-derived line counts. Use the same literal path admission for both.
  const numstat = visibleTracked.length
    ? await git(ws.root, ["diff", "--relative", base, "--numstat", "-z", "--no-renames", "--no-ext-diff", "--no-textconv", "--", ...visibleTracked.map((p) => `:(literal)${p}`)], 4 * 1024 * 1024)
    : null;
  const counts = new Map<string, { adds: number | null; dels: number | null; binary: boolean }>();
  for (const row of (numstat?.out.toString("utf8") ?? "").split("\u0000").filter(Boolean)) {
    const m = /^(-|\d+)\t(-|\d+)\t(.*)$/s.exec(row);
    if (m) counts.set(m[3]!, { adds: m[1] === "-" ? null : Number(m[1]), dels: m[2] === "-" ? null : Number(m[2]), binary: m[1] === "-" });
  }
  for (const f of files) { const c = counts.get(f.path); if (c) Object.assign(f, c); }
  // The patch: tracked changes (hidden paths excluded by pathspec), then untracked text files as additions.
  // Each file's section is kept only within its own share and the whole budget: one huge file never starves the rest.
  let patch = "", cutBytes = false;
  const byPath = new Map(files.map((f) => [f.path, f]));
  const take = (section: string, f: WorkspaceChange | undefined) => {
    const n = Buffer.byteLength(section);
    if (n > WORKSPACE_LIMITS.fileDiffBytes) { if (f) f.tooLarge = true; return; }
    if (Buffer.byteLength(patch) + n > WORKSPACE_LIMITS.diffBytes) { cutBytes = true; if (f) f.tooLarge = true; return; }
    patch += section;
  };
  if (visibleTracked.length) {
    const r = await git(ws.root, ["diff", "--relative", base, "--src-prefix=a/", "--dst-prefix=b/", "--no-color", "--no-ext-diff", "--no-textconv", "--no-renames", "-U3", "--", ...visibleTracked.map((p) => `:(literal)${p}`)], 16 * 1024 * 1024);
    if (r.cut) cutBytes = true;
    for (const section of r.out.toString("utf8").split(/(?=^diff --git )/m).filter(Boolean)) {
      const path = workspaceDiffPath(section);
      take(section, path === null ? undefined : byPath.get(path));
    }
  }
  let untrackedShown = 0;
  for (const f of files) {
    if (!f.untracked || f.hidden) continue;
    if (untrackedShown >= WORKSPACE_LIMITS.untrackedDiffFiles) { cutFiles = true; break; }
    const abs = resolve(ws.root, f.path);
    const st = await lstat(abs).catch(() => null);
    if (!st || !st.isFile()) continue;                                          // a link or a special file: listed, no diff
    if (st.size > WORKSPACE_LIMITS.fileDiffBytes) { f.tooLarge = true; continue; }
    const r = await git(ws.root, ["diff", "--no-index", "--src-prefix=a/", "--dst-prefix=b/", "--no-color", "--no-ext-diff", "--no-textconv", "--", "/dev/null", f.path], WORKSPACE_LIMITS.fileDiffBytes * 2);
    const text = r.out.toString("utf8");
    if (/^Binary files /m.test(text)) { f.binary = true; continue; }
    f.adds = (text.match(/^\+(?!\+\+)/gm) ?? []).length; f.dels = 0;
    take(text, f); untrackedShown++;
  }
  return { repo: true, branch, comparison, files, patch, cut: { files: cutFiles, bytes: cutBytes }, hiddenCount: files.filter((f) => f.hidden).length };
}

/**
 * #3160: one file's diff against HEAD (or as an addition when untracked), for highlighting what an edit changed. Hidden
 * files are refused like a read; outside a repository there is no diff (`repo: false`). Same caps as Changes' per file.
 */
export async function workspaceFileDiff(ws: WorkspaceRoot, rel: unknown): Promise<{ path: string; repo: boolean; patch: string; tooLarge: boolean; binary: boolean }> {
  const place = await placeOf(ws, rel);
  if (isHiddenPath(place.rel)) throw new WorkspaceError("hidden");
  const st = await lstat(place.abs).catch(() => null);
  if (st?.isSymbolicLink()) throw new WorkspaceError("symlink");
  if (st && !st.isFile()) throw new WorkspaceError("not_a_file");
  const none = { path: place.rel, repo: false, patch: "", tooLarge: false, binary: false };
  if (!(await isRepo(ws.root))) return none;
  const hasHead = (await git(ws.root, ["rev-parse", "--verify", "-q", "HEAD"], 4096)).out.length > 0;
  const tracked = (await git(ws.root, ["ls-files", "--error-unmatch", "--", `:(literal)${place.rel}`], 4096)).out.length > 0;
  const r = tracked
    ? await git(ws.root, ["diff", hasHead ? "HEAD" : EMPTY_TREE, "--no-color", "--no-ext-diff", "--no-textconv", "--no-renames", "-U3", "--", `:(literal)${place.rel}`], WORKSPACE_LIMITS.fileDiffBytes * 2)
    : st ? await git(ws.root, ["diff", "--no-index", "--no-color", "--no-ext-diff", "--no-textconv", "--", "/dev/null", place.rel], WORKSPACE_LIMITS.fileDiffBytes * 2) : null;
  const text = r ? r.out.toString("utf8") : "";
  if (/^Binary files /m.test(text)) return { ...none, repo: true, binary: true };
  if (Buffer.byteLength(text) > WORKSPACE_LIMITS.fileDiffBytes || r?.cut) return { ...none, repo: true, tooLarge: true };
  return { ...none, repo: true, patch: text };
}

// ── the tree ──

/**
 * M-3765: AgEnD's own files in an agent's folder that are always listed, even when gitignored: the agent's long-form memory
 * (soul.md, at the folder's top). Read as any other file (size limits; never a secret by name).
 */
export const ALWAYS_LISTED = Object.freeze(["soul.md"]);
/**
 * `ignored` on an entry: git ignores it (listed only because it is always listed, or because `showIgnored` asked for
 * everything). Never set outside a repository.
 */
export interface WorkspaceEntry { name: string; type: "dir" | "file" | "symlink" | "other"; size: number | null; hidden: boolean; ignored?: true }
/**
 * One directory's entries (directories first, then names). In a repository gitignored ones are left out, except AgEnD's
 * own always-listed files at the top (M-3765); `showIgnored` lists them all, each marked `ignored`. Secret-looking names
 * stay hidden (listed, never read) and AgEnD's state directory stays out either way.
 */
export async function workspaceList(ws: WorkspaceRoot, rel: unknown, opts: { showIgnored?: boolean } = {}): Promise<{ path: string; entries: WorkspaceEntry[]; cut: boolean }> {
  const place = await placeOf(ws, rel ?? "", true);
  const st = await lstat(place.abs).catch(() => null);
  if (!st) throw new WorkspaceError("not_found");
  if (st.isSymbolicLink()) throw new WorkspaceError("symlink");
  if (!st.isDirectory()) throw new WorkspaceError("not_a_directory");
  if (place.rel && isHiddenPath(place.rel)) throw new WorkspaceError("hidden");
  const names = (await readdir(place.abs)).sort();
  let ignored = new Set<string>();
  if (await isRepo(ws.root)) {
    const candidates = names.map((n) => (place.rel ? `${place.rel}/${n}` : n));
    if (candidates.length) {
      const r = await new Promise<Buffer>((done) => {
        const child = execFile("git", ["-C", ws.root, "-c", "core.fsmonitor=false", "check-ignore", "-z", "--stdin"],
          { encoding: "buffer", timeout: WORKSPACE_LIMITS.gitTimeoutMs, maxBuffer: 4 * 1024 * 1024, env: { ...process.env, GIT_OPTIONAL_LOCKS: "0", GIT_NO_LAZY_FETCH: "1", GIT_ALLOW_PROTOCOL: "", GIT_NO_REPLACE_OBJECTS: "1", GIT_CONFIG_NOSYSTEM: "1", LC_ALL: "C" } },
          (_err, out) => done(Buffer.isBuffer(out) ? out : Buffer.alloc(0)));
        child.stdin?.end(candidates.join("\u0000") + "\u0000");
      });
      ignored = new Set(r.toString("utf8").split("\u0000").filter(Boolean));
    }
  }
  const entries: WorkspaceEntry[] = [];
  let cut = false;
  for (const name of names) {
    const childRel = place.rel ? `${place.rel}/${name}` : name;
    const isIgnored = ignored.has(childRel);
    if (isIgnored && !opts.showIgnored && !(place.rel === "" && ALWAYS_LISTED.includes(name))) continue;
    const abs = join(place.abs, name);
    if (ws.state && under(abs, ws.state)) continue;
    if (entries.length >= WORKSPACE_LIMITS.dirEntries) { cut = true; break; }
    const s = await lstat(abs).catch(() => null);
    if (!s) continue;
    const type = s.isSymbolicLink() ? "symlink" : s.isDirectory() ? "dir" : s.isFile() ? "file" : "other";
    entries.push({ name, type, size: type === "file" ? s.size : null, hidden: isHiddenPath(childRel), ...(isIgnored ? { ignored: true as const } : {}) });
  }
  entries.sort((a, b) => (a.type === "dir") === (b.type === "dir") ? (a.name < b.name ? -1 : a.name > b.name ? 1 : 0) : a.type === "dir" ? -1 : 1);
  return { path: place.rel, entries, cut };
}

// ── one file ──

export type WorkspaceFile =
  | { kind: "text"; path: string; size: number; text: string }
  | { kind: "image"; path: string; size: number; mime: string }
  | { kind: "binary" | "too_large"; path: string; size: number };

/** Open a regular file under the root without following a symlink (O_NOFOLLOW), never waiting on a FIFO (O_NONBLOCK). */
async function openPlain(ws: WorkspaceRoot, rel: unknown) {
  const place = await placeOf(ws, rel);
  if (isHiddenPath(place.rel)) throw new WorkspaceError("hidden");
  const st = await lstat(place.abs).catch(() => null);
  if (!st) throw new WorkspaceError("not_found");
  if (st.isSymbolicLink()) throw new WorkspaceError("symlink");
  if (!st.isFile()) throw new WorkspaceError("not_a_file");
  const fh = await open(place.abs, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK | fsConstants.O_NOCTTY).catch(() => { throw new WorkspaceError("not_a_file"); });
  const fst = await fh.stat();
  if (!fst.isFile() || fst.ino !== st.ino || fst.dev !== st.dev) { await fh.close(); throw new WorkspaceError("not_a_file"); }
  return { place, fh, size: fst.size };
}

/** A file as the viewer shows it: text (UTF-8, up to 1 MiB), an image (served raw by `workspaceImage`), or why not. */
export async function workspaceFile(ws: WorkspaceRoot, rel: unknown): Promise<WorkspaceFile> {
  const { place, fh, size } = await openPlain(ws, rel);
  try {
    const mime = IMAGE_TYPES[extname(place.rel).toLowerCase()];
    if (mime) return { kind: size > WORKSPACE_LIMITS.fileBytes * 8 ? "too_large" : "image", path: place.rel, size, ...(size > WORKSPACE_LIMITS.fileBytes * 8 ? {} : { mime }) } as WorkspaceFile;
    if (size > WORKSPACE_LIMITS.fileBytes) return { kind: "too_large", path: place.rel, size };
    const buf = Buffer.alloc(size);
    const { bytesRead } = await fh.read(buf, 0, size, 0);
    const bytes = buf.subarray(0, bytesRead);
    if (bytes.subarray(0, 8192).includes(0)) return { kind: "binary", path: place.rel, size };
    const text = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
    return { kind: "text", path: place.rel, size, text };
  } finally { await fh.close(); }
}
/** An image's bytes for the viewer's <img> (a known image extension only, at most 8 MiB). */
export async function workspaceImage(ws: WorkspaceRoot, rel: unknown): Promise<{ mime: string; bytes: Buffer }> {
  const { place, fh, size } = await openPlain(ws, rel);
  try {
    const mime = IMAGE_TYPES[extname(place.rel).toLowerCase()];
    if (!mime || size > WORKSPACE_LIMITS.fileBytes * 8) throw new WorkspaceError("not_a_file");
    const buf = Buffer.alloc(size);
    const { bytesRead } = await fh.read(buf, 0, size, 0);
    return { mime, bytes: buf.subarray(0, bytesRead) };
  } finally { await fh.close(); }
}
