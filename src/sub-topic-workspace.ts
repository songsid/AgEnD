import { lstatSync, mkdirSync, realpathSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { present } from "./sub-topic-files.js";

export const WORKSPACE_REFUSAL = "AgEnD couldn’t verify the workspace. Ask an administrator to check the agent’s folder and Git settings.";
export const MAIN_BRANCH_REFUSAL = "Could not find a main branch (main or origin/main) to start this sub-topic from.";

/**
 * Resolves the repository's default main commit SHA without ever falling back to the parent's current HEAD.
 * Checks local `refs/heads/main`, then `refs/remotes/origin/main`, then `refs/remotes/origin/HEAD`.
 */
export async function resolveMainCommit(
  dir: string,
  git: (cwd: string, args: string[]) => Promise<string>,
): Promise<string | null> {
  const run = (args: string[]) => git(dir, args).then(s => s.trim());
  for (const ref of ["refs/heads/main", "refs/remotes/origin/main"]) {
    try {
      const sha = await run(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
      if (sha) return sha;
    } catch { /* try next */ }
  }
  try {
    const sym = await run(["symbolic-ref", "-q", "refs/remotes/origin/HEAD"]);
    if (sym.startsWith("refs/remotes/origin/")) {
      const sha = await run(["rev-parse", "--verify", "--quiet", `${sym}^{commit}`]);
      if (sha) return sha;
    }
  } catch { /* no origin/HEAD */ }
  return null;
}

export function ownWorkspace(home: string, parent: string, directory: string): boolean {
  return isAbsolute(home) && !/[/\\]/.test(parent) && parent !== "." && parent !== ".." && !!parent
    && directory === join(home, "workspaces", parent);
}

// No project_roots exception for a linked checkout, redirected metadata or a reused child.
export function checkWorkspace(home: string, parent: string, child: string, requireGit: boolean): void {
  const dir = join(home, "workspaces", parent);
  const root = join(home, "sub-topics");
  const git = join(dir, ".git");
  const folder = (path: string) => lstatSync(path).isDirectory();
  if (!ownWorkspace(home, parent, dir) || !child.startsWith(parent + "-sub") || !/^[1-9]\d*$/.test(child.slice(parent.length + 4))
    || !folder(home) || !folder(join(home, "workspaces")) || !folder(dir) || !folder(root) || present(join(root, child))) throw Error(WORKSPACE_REFUSAL);
  if (["GIT_DIR", "GIT_WORK_TREE", "GIT_COMMON_DIR", "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES", "GIT_INDEX_FILE"]
    .some(key => process.env[key] !== undefined)) throw Error(WORKSPACE_REFUSAL);
  if (!requireGit && !present(git)) return;
  if (!folder(git) || present(join(git, "commondir")) || present(join(git, "objects", "info", "alternates"))
    || ["HEAD", "config", "objects", "objects/info", "refs", "refs/heads", "packed-refs", "worktrees"].some(p => lstatSync(join(git, p), { throwIfNoEntry: false })?.isSymbolicLink()))
    throw Error(WORKSPACE_REFUSAL);
}

/** Only a genuinely unborn branch or a non-repository gets the empty-folder path. */
export async function workspaceHead(home: string, parent: string, child: string,
  git: (cwd: string, args: string[]) => Promise<string>,
  startFrom: "head" | "main" = "head"): Promise<string | null> {
  const root = join(home, "sub-topics");
  if (!lstatSync(home).isDirectory()) throw Error(WORKSPACE_REFUSAL);
  if (!present(root)) mkdirSync(root, { mode: 0o700 });
  checkWorkspace(home, parent, child, false);
  const dir = join(home, "workspaces", parent);
  const metadata = join(dir, ".git");
  const run = (args: string[]) => git(dir, args).then(s => s.trim());
  if (!present(metadata)) {
    if (await run(["rev-parse", "--git-dir"]).catch(() => null) === null) return null;
    throw Error(WORKSPACE_REFUSAL);
  }
  const [top, actual, common] = (await run(["rev-parse", "--show-toplevel", "--absolute-git-dir", "--git-common-dir"])).split(/\r?\n/);
  if (resolve(top) !== realpathSync(dir) || resolve(actual) !== realpathSync(metadata)
    || resolve(dir, common) !== realpathSync(metadata)) throw Error(WORKSPACE_REFUSAL);
  let head: string;
  try { head = await run(["rev-parse", "--verify", "HEAD^{commit}"]); }
  catch {
    const ref = await run(["symbolic-ref", "-q", "HEAD"]);
    if (!ref.startsWith("refs/heads/") || present(join(metadata, ref)) || await run(["for-each-ref", "--count=1"])) throw Error(WORKSPACE_REFUSAL);
    return null;
  }
  if (startFrom !== "main") return head;
  const mainSha = await resolveMainCommit(dir, git);
  if (!mainSha) throw Error(MAIN_BRANCH_REFUSAL);
  return mainSha;
}
