/**
 * M-4350 (sub-topic chats §3): does deleting this agent discard work nobody committed?
 *
 * An agent created on its own branch (`worktree_source`) works in a git worktree, and deleting the agent removes that
 * worktree with `git worktree remove --force`. Commits are safe (the branch stays), but uncommitted and untracked files
 * go with it. Before a removal, while the agent still runs, the worktree is asked with `git status`.
 *
 * What AgEnD itself writes into an agent's folder is not the person's work and is left out:
 * - the skills it publishes (the names in each skills folder's `.agend-managed-skills.json`, and that file);
 * - kiro's agent, steering and core-rules files it names `agend-…`;
 * - its marked blocks inside instruction files (`AGENTS.md`, `CLAUDE.md`, …): such a file counts only when something
 *   other than those blocks changed;
 * - its MCP entries in `.mcp.json`, `.kiro/settings/mcp.json` and `opencode.json` (each names a launcher in the
 *   agent's own instance folder) and opencode's instructions entry there: such a file counts only when something else
 *   changed.
 * When in doubt (a file that can't be read or parsed), it counts: the person is asked rather than their work lost.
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
}

const run = promisify(execFile);
const GIT_TIMEOUT_MS = 15_000;
const SKILLS = /^(\.claude|\.agents|\.grok|\.kiro)\/skills\/([^/]+)(\/|$)/;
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
    return s.includes(instanceDir) || s.includes("AGEND_GROK_MCP_DIR");
  };
  for (const key of ["mcpServers", "mcp"]) {
    const servers = out[key];
    if (!servers || typeof servers !== "object" || Array.isArray(servers)) continue;
    const kept = Object.fromEntries(Object.entries(servers as Record<string, unknown>).filter(([, v]) => !ours(v)));
    if (Object.keys(kept).length) out[key] = kept; else delete out[key];
  }
  if (Array.isArray(out.instructions)) {
    const kept = out.instructions.filter(p => !(typeof p === "string" && p.startsWith(instanceDir)));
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
    const head = async (file: string): Promise<string> =>
      String((await run("git", ["-C", path, "show", `HEAD:${file}`], { timeout: GIT_TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024, encoding: "utf8" })).stdout);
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
      const skill = SKILLS.exec(file);
      if (skill) return skill[2] === ".agend-managed-skills.json" || managedSkills(skill[1]!).has(skill[2]!);
      if (KIRO_OWNED.some(re => re.test(file))) return true;
      const untracked = code === "??";
      if (INSTRUCTION_FILES.has(file)) {
        const now = stripBlocks(readFileSync(join(path, file), "utf8"));
        return untracked ? now === "" : now === stripBlocks(await head(file));
      }
      if (MCP_FILES.has(file)) {
        const now = stripMcp(readFileSync(join(path, file), "utf8"), instanceDir);
        if (now === undefined) return false;
        if (untracked) return Object.keys(now as object).length === 0;
        const before = stripMcp(await head(file), instanceDir);
        return before !== undefined && stable(now) === stable(before);
      }
      return false;
    };
    let changes = 0;
    for (const entry of String(stdout).split("\0")) {
      if (entry.length < 4) continue;
      let ours = false;
      try { ours = await agendOwned(entry.slice(0, 2), entry.slice(3)); } catch { /* unreadable: it counts */ }
      if (!ours) changes++;
    }
    return { path, changes };
  } catch {
    return { path, changes: null };
  }
}
