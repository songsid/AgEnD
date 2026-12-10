/**
 * M-4350 (sub-topic chats §3): does deleting this agent discard work nobody committed?
 *
 * An agent created on its own branch (`worktree_source`) works in a git worktree, and deleting the agent removes that
 * worktree with `git worktree remove --force`. Commits are safe (the branch stays), but uncommitted and untracked files
 * go with it. Before a removal, while the agent still runs, the worktree is asked with `git status`.
 *
 * What AgEnD itself writes into an agent's folder is not the person's work and is left out:
 * - the skills it publishes: the `SKILL.md` of each name in a skills folder's `.agend-managed-skills.json`, and that
 *   file (AgEnD rewrites that `SKILL.md` on every sync, so an edit there is overwritten at the next start anyway). Any
 *   other file in such a skill's folder is the person's, and so is a staged copy of any of these (AgEnD never stages);
 * - kiro's agent, steering and core-rules files it names `agend-…`;
 * - its marked blocks inside instruction files (`AGENTS.md`, `CLAUDE.md`, …): such a file counts only when something
 *   other than those blocks changed;
 * - its MCP entries in `.mcp.json`, `.kiro/settings/mcp.json` and `opencode.json` (each names a launcher in the
 *   agent's own instance folder) and opencode's instructions entry there: such a file counts only when something else
 *   changed.
 * Such a file is compared in the worktree and, when it is staged, in the index too: a staged edit counts even when the
 * worktree copy was put back. When in doubt (a file that can't be read or parsed), it counts: the person is asked
 * rather than their work lost.
 *
 * Ignored files are not counted, as git itself counts them (a worktree with only ignored files is "clean" to
 * `git worktree remove`): build output and dependencies would otherwise make every worktree read as holding work.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { execFile } from "./child-process.js";

export interface WorktreeState {
  /** The worktree's folder. */
  path: string;
  /** Uncommitted entries (tracked changes and untracked files) that aren't AgEnD's own; null: the state couldn't be read. */
  changes: number | null;
  /** AgEnD's own entries (paths relative to the worktree): what a removal without consent takes out before git's own. */
  owned?: Array<{ file: string; code: string }>;
}

const run = promisify(execFile);
const GIT_TIMEOUT_MS = 15_000;
const SKILLS = /^(\.claude|\.agents|\.grok|\.kiro)\/skills\/([^/]+)(?:\/(.*))?$/;
const KIRO_OWNED = [/^\.kiro\/agents\/agend-[^/]+\.json(\.bak)?$/, /^\.kiro\/steering\/agend-[^/]+\.md$/, /^\.kiro\/steering\/core-rules\.md$/];
const INSTRUCTION_FILES = new Set(["AGENTS.md", "CLAUDE.md", ".agents/AGENTS.md", ".agents/agents.md", ".kiro/steering/project.md"]);
const MCP_FILES = new Set([".mcp.json", ".kiro/settings/mcp.json", "opencode.json"]);
// The per-agent block (codex, grok, muse, antigravity: backend/marker-utils.ts) and General's two managed blocks.
const BLOCKS = [
  /\n?<!-- AGEND:[^\n]*?:BEGIN -->\n[\s\S]*?<!-- AGEND:[^\n]*?:END -->\n?/g,
  /\n?<!-- >>> agend:general-role [^\n]*-->[\s\S]*?<!-- <<< agend:general-role -->\n?/g,
  /\n?<!-- >>> agend:core-rules [^\n]*-->[\s\S]*?<!-- <<< agend:core-rules -->\n?/g,
];

const stripBlocks = (text: string): string => BLOCKS.reduce((t, re) => t.replace(re, "\n"), text).trim();

/** An MCP config with AgEnD's own entries taken out; undefined when it isn't a JSON object. */
function stripMcp(text: string, instanceDir: string): unknown {
  let doc: unknown;
  try { doc = JSON.parse(text); } catch { return undefined; }
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) return undefined;
  const out = { ...(doc as Record<string, unknown>) };
  const ours = (v: unknown): boolean => {
    const s = JSON.stringify(v) ?? "";
    // The folder itself or a path inside it ("…/dev" never matches "…/dev-2/…").
    return s.includes(`${instanceDir}/`) || s.includes(JSON.stringify(instanceDir)) || s.includes("AGEND_GROK_MCP_DIR");
  };
  for (const key of ["mcpServers", "mcp"]) {
    const servers = out[key];
    if (!servers || typeof servers !== "object" || Array.isArray(servers)) continue;
    const kept = Object.fromEntries(Object.entries(servers as Record<string, unknown>).filter(([, v]) => !ours(v)));
    if (Object.keys(kept).length) out[key] = kept; else delete out[key];
  }
  if (Array.isArray(out.instructions)) {
    const kept = out.instructions.filter(p => !(typeof p === "string" && (p === instanceDir || p.startsWith(`${instanceDir}/`))));
    if (kept.length) out.instructions = kept; else delete out.instructions;
  }
  delete out.$schema;
  return out;
}

const stable = (v: unknown): string => JSON.stringify(v, (_k, x) => x && typeof x === "object" && !Array.isArray(x)
  ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => a.localeCompare(b))) : x);

/**
 * The agent's worktree and what deleting it would discard, or null when the agent has no worktree of its own (no
 * `worktree_source`) or its folder is already gone (nothing left to lose). `instanceDir` is the agent's AgEnD folder,
 * which AgEnD's MCP entries name.
 */
export async function worktreeChanges(config: { worktree_source?: string; working_directory?: string },
  instanceDir: string): Promise<WorktreeState | null> {
  const path = config.working_directory;
  if (!config.worktree_source || !path || !existsSync(path)) return null;
  try {
    // -z: paths raw (no quoting), one NUL-ended entry each; --no-renames: one path per entry; every untracked file, so
    // AgEnD's own files can be told apart from a person's new files beside them.
    const { stdout } = await run("git", ["-C", path, "status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all"],
      { timeout: GIT_TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024, encoding: "utf8" });
    // `HEAD:<file>` the committed copy, `:<file>` the staged one.
    const show = async (spec: string): Promise<string> =>
      String((await run("git", ["-C", path, "show", spec], { timeout: GIT_TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024, encoding: "utf8" })).stdout);
    const managed = new Map<string, Set<string>>();
    const managedSkills = (dir: string): Set<string> => {
      let names = managed.get(dir);
      if (!names) {
        names = new Set();
        try {
          const parsed: unknown = JSON.parse(readFileSync(join(path, dir, "skills", ".agend-managed-skills.json"), "utf8"));
          if (Array.isArray(parsed)) for (const n of parsed) if (typeof n === "string") names.add(n);
        } catch { /* no manifest: none of them is AgEnD's */ }
        managed.set(dir, names);
      }
      return names;
    };
    const agendOwned = async (code: string, file: string): Promise<boolean> => {
      if (code.includes("D")) return false;                 // a deleted file is never AgEnD's doing
      // A staged copy is something a person did (AgEnD never stages): it counts, whatever the path.
      const staged = code[0] !== " " && code[0] !== "?";
      const skill = SKILLS.exec(file);
      if (skill && staged) return false;
      if (skill) return skill[3] === undefined ? skill[2] === ".agend-managed-skills.json"
        : skill[3] === "SKILL.md" && managedSkills(skill[1]!).has(skill[2]!);
      if (KIRO_OWNED.some(re => re.test(file))) return !staged;
      // The copies to judge: the worktree's, and the index's when something is staged ("A"/"M" in the first column).
      // They must match the committed copy (none for a new file) once AgEnD's own parts are taken out.
      const isNew = code === "??" || code[0] === "A";
      const copies = async (): Promise<string[]> => [readFileSync(join(path, file), "utf8"), ...(staged ? [await show(`:${file}`)] : [])];
      if (INSTRUCTION_FILES.has(file)) {
        const base = isNew ? "" : stripBlocks(await show(`HEAD:${file}`));
        return (await copies()).every(text => stripBlocks(text) === base);
      }
      if (MCP_FILES.has(file)) {
        const base = isNew ? {} : stripMcp(await show(`HEAD:${file}`), instanceDir);
        if (base === undefined) return false;
        return (await copies()).every(text => { const now = stripMcp(text, instanceDir); return now !== undefined && stable(now) === stable(base); });
      }
      return false;
    };
    let changes = 0;
    const owned: Array<{ file: string; code: string }> = [];
    for (const entry of String(stdout).split("\0")) {
      if (entry.length < 4) continue;
      let ours = false;
      try { ours = await agendOwned(entry.slice(0, 2), entry.slice(3)); } catch { /* unreadable: it counts */ }
      if (ours) owned.push({ file: entry.slice(3), code: entry.slice(0, 2) }); else changes++;
    }
    return { path, changes, owned };
  } catch {
    return { path, changes: null };
  }
}
