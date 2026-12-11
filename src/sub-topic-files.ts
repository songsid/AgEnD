/**
 * M-4350 PR 2 (sub-topic chats §8.1): what the parent's folder holds outside git, copied into a new child's folder.
 * - `soul.md`, when the repo doesn't track it;
 * - each skill folder in the parent's skills folders (`.claude/skills`, `.agents/skills`, `.grok/skills`, `.kiro/skills`)
 *   that the repo doesn't track and AgEnD didn't publish (its manifest names those; the child's own start writes them).
 *
 * Each copied file is recorded as AgEnD's write (agend-written.ts), so the clean-only check before a deletion (§8)
 * counts it only once its bytes change. A copy the child edits is then the child's work, and asks like any other.
 * The copies are read-only for the child's work by instruction (the handoff), not by permission.
 */
import { constants, copyFileSync, lstatSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { recordAgendWrite } from "./agend-written.js";

export const SUB_TOPIC_SKILL_DIRS = [".claude/skills", ".agents/skills", ".grok/skills", ".kiro/skills"] as const;
const MANIFEST = ".agend-managed-skills.json";
/** A skill folder is copied only within these bounds: a parent's folder of build output is not a skill. */
const MAX_FILES = 500;
const MAX_BYTES = 8 * 1024 * 1024;

function publishedSkills(skillsDir: string): Set<string> {
  try {
    const names: unknown = JSON.parse(readFileSync(join(skillsDir, MANIFEST), "utf8"));
    return new Set(Array.isArray(names) ? names.filter((n): n is string => typeof n === "string") : []);
  } catch { return new Set(); }
}

/** `root`/`rel` reached with no symlink on the way (`rel`'s own components, the leaf too); false when one is a link. */
function noLinksUnder(root: string, rel: string): boolean {
  let p = root;
  for (const part of rel.split(sep).filter(Boolean)) {
    p = join(p, part);
    try { if (lstatSync(p).isSymbolicLink()) return false; }
    catch (err) { if ((err as NodeJS.ErrnoException).code === "ENOENT") return true; throw err; }
  }
  return true;
}
/** Whether anything is at `p`: a dangling symlink counts (existsSync follows it and says no). */
export function present(p: string): boolean {
  try { lstatSync(p); return true; } catch (err) { if ((err as NodeJS.ErrnoException).code === "ENOENT") return false; throw err; }
}
/** `childDir`/`relDir`'s folders made one at a time, none of them (old or new) a link. False when one is. */
function makeDirsUnder(childDir: string, relDir: string): boolean {
  let p = childDir;
  for (const part of relDir.split(sep).filter(Boolean)) {
    p = join(p, part);
    try {
      const st = lstatSync(p);
      if (st.isSymbolicLink() || !st.isDirectory()) return false;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
      mkdirSync(p);
    }
  }
  return true;
}

/** Every regular file under `dir` (symlinks and special files are left out), within the bounds; null when over them. */
function filesUnder(dir: string): string[] | null {
  const out: string[] = [];
  let bytes = 0;
  const walk = (d: string): boolean => {
    for (const entry of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, entry.name);
      if (entry.isDirectory()) { if (!walk(p)) return false; continue; }
      if (!entry.isFile()) continue;
      bytes += lstatSync(p).size;
      out.push(p);
      if (out.length > MAX_FILES || bytes > MAX_BYTES) return false;
    }
    return true;
  };
  return walk(dir) ? out : null;
}

/**
 * Copy them in. `tracked(rel)` says whether the parent's repo tracks a path (always false outside git). Returns the
 * copied paths, relative to the child's folder. Best effort: what can't be copied is left out and logged by the caller.
 */
export function copyParentFiles(parentDir: string, childDir: string, childInstanceDir: string, tracked: (rel: string) => boolean,
  warn: (what: string, err: unknown) => void = () => {}): string[] {
  const copied: string[] = [];
  // Both sides stay in their folders: no symlink on the way to the source (from the parent's folder) or to the
  // destination (from the child's), and the file is made new — never written through an existing name or a dangling link.
  const copy = (from: string): void => {
    const rel = relative(parentDir, from), to = join(childDir, rel);
    if (!noLinksUnder(parentDir, rel)) { warn(rel, new Error("a symlink on the way to it")); return; }
    if (present(to)) return;                                      // the worktree has it from git: never overwritten
    const relDir = rel.split(sep).slice(0, -1).join(sep);
    if (!makeDirsUnder(childDir, relDir)) { warn(rel, new Error("a symlink on the way to its copy")); return; }
    copyFileSync(from, to, constants.COPYFILE_EXCL);
    recordAgendWrite(childInstanceDir, childDir, to, readFileSync(to));
    copied.push(rel);
  };
  const soul = join(parentDir, "soul.md");
  try { if (present(soul) && lstatSync(soul).isFile() && !tracked("soul.md")) copy(soul); } catch (err) { warn("soul.md", err); }
  for (const dir of SUB_TOPIC_SKILL_DIRS) {
    const skillsDir = join(parentDir, dir);
    let entries: string[];
    // Each folder on the way (`.claude`, then `skills`) is a real folder, not a link out of the parent's.
    try { entries = noLinksUnder(parentDir, dir) && present(skillsDir) && lstatSync(skillsDir).isDirectory() ? readdirSync(skillsDir) : []; } catch (err) { warn(dir, err); continue; }
    const published = publishedSkills(skillsDir);
    for (const name of entries) {
      const skill = join(skillsDir, name);
      try {
        if (published.has(name) || !lstatSync(skill).isDirectory() || tracked(`${dir}/${name}`)) continue;
        const files = filesUnder(skill);
        if (!files) { warn(`${dir}/${name}`, new Error("over the copy bounds")); continue; }
        for (const f of files) if (!tracked(relative(parentDir, f))) copy(f);
      } catch (err) { warn(`${dir}/${name}`, err); }
    }
  }
  return copied;
}
