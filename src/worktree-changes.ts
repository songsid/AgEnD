/**
 * M-4350 (sub-topic chats §3): does deleting this agent discard work nobody committed?
 *
 * An agent created on its own branch (`worktree_source`) works in a git worktree, and deleting the agent removes that
 * worktree. Commits are safe (the branch stays); uncommitted and untracked files would go with it, so without the
 * person's choice to discard them the removal happens only when this finds none (instance-lifecycle.ts,
 * removeWorktreeKeepingWork: on a frozen copy, see there).
 *
 * What AgEnD itself writes into an agent's folder is not the person's work and is left out — decided by content, never by
 * a file's name alone (#5082 review r3): a whole file is AgEnD's only while its bytes are what AgEnD writes there.
 * - a published skill's `SKILL.md` and the skills folder's `.agend-managed-skills.json`, and kiro's copies of the
 *   bundled steering (`core-rules.md`): recomputed from the bundled source, as the sync renders them (each request-
 *   context mode). Any other file in a skill's folder is the person's;
 * - kiro's per-agent files (`agents/agend-….json`, V3's `.bak` of it, `steering/agend-….md`): their sha256 must be one
 *   AgEnD recorded when it wrote them (agend-written.ts);
 * - any file AgEnD recorded writing there, while its bytes are one of those writes (M-4350 PR 2: a sub-topic's copies
 *   of its parent's `soul.md` and skills);
 * - a staged copy of any of those is the person's (AgEnD never stages);
 * - its marked blocks inside instruction files (`AGENTS.md`, `CLAUDE.md`, …; each says that edits inside it are
 *   overwritten): such a file counts only when something other than those blocks changed;
 * - its MCP entries in `.mcp.json`, `.kiro/settings/mcp.json` and `opencode.json` (each names a launcher in the
 *   agent's own instance folder) and opencode's instructions entry there: such a file counts only when something else
 *   changed.
 * Such a file is compared in the worktree and, when it is staged, in the index too: a staged edit counts even when the
 * worktree copy was put back. When in doubt (a file that can't be read or parsed), it counts: the person is asked
 * rather than their work lost.
 *
 * A submodule's own changes count (whatever its `ignore` setting), and so does an initialized submodule even when clean:
 * its repository would go with the worktree.
 *
 * Ignored files are not counted, as git itself counts them (a worktree with only ignored files is "clean" to
 * `git worktree remove`): build output and dependencies would otherwise make every worktree read as holding work.
 */
import { lstat, open } from "node:fs/promises";
import { constants, existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { kiroServerKey, kiroWrapperPath } from "./backend/kiro-agent.js";
import { agendWrittenHashes, sha256 } from "./agend-written.js";
import { BUNDLED_SKILLS_DIR, bundledSkillContents } from "./bundled-skills.js";
import { requestContextSkillText, requestContextSteeringText, type RequestContextKnowledgeMode } from "./request-context-knowledge.js";
import { promisify } from "node:util";
import { execFile } from "./child-process.js";

export interface WorktreeState {
  /** The worktree's folder. */
  path: string;
  /** Uncommitted entries (tracked changes and untracked files) that aren't AgEnD's own; null: the state couldn't be read. */
  changes: number | null;
  preview?: string;
}

const run = promisify(execFile);
const GIT_TIMEOUT_MS = 15_000;
const SKILLS = /^(\.claude|\.agents|\.grok|\.kiro)\/skills\/([^/]+)(?:\/(.*))?$/;
const KIRO_RECORDED = [/^(\.kiro\/agents\/agend-[^/]+\.json)(?:\.bak)?$/, /^(\.kiro\/steering\/agend-[^/]+\.md)$/];
const KIRO_STEERING = /^\.kiro\/steering\/([^/]+\.md)$/;
const MODES: RequestContextKnowledgeMode[] = [null, "active", "draining", "off"];
const STEERING_DIR = join(dirname(BUNDLED_SKILLS_DIR), "steering");

/** Every text AgEnD's sync could have written: each request-context mode's rendering, the ones that render. */
const images = (render: (mode: RequestContextKnowledgeMode) => string): Set<string> => {
  const out = new Set<string>();
  for (const mode of MODES) { try { out.add(render(mode)); } catch { /* that mode doesn't render this source */ } }
  return out;
};
const bundledNames = (): Set<string> => {
  try { return new Set(readdirSync(BUNDLED_SKILLS_DIR).filter(n => existsSync(join(BUNDLED_SKILLS_DIR, n, "SKILL.md")))); } catch { return new Set(); }
};
/** A published skill's SKILL.md, as the sync writes it; none for a name AgEnD doesn't ship. */
const skillImages = (name: string): Set<string> => {
  if (!bundledNames().has(name)) return new Set();
  const source = bundledSkillContents(join(BUNDLED_SKILLS_DIR, name));
  return images(mode => requestContextSkillText(name, source, mode));
};
/** kiro's copy of a bundled steering file, as the sync writes it (only core-rules.md varies with the mode). */
const steeringImages = (file: string): Set<string> => {
  let source: string;
  try { source = readFileSync(join(STEERING_DIR, file), "utf8"); } catch { return new Set(); }
  return file === "core-rules.md" ? images(mode => requestContextSteeringText(source, mode)) : new Set([source]);
};
/** The manifest the sync writes: bundled names, in order, each once. */
const isManifest = (text: string): boolean => {
  let names: unknown;
  try { names = JSON.parse(text); } catch { return false; }
  if (!Array.isArray(names) || !names.every((n): n is string => typeof n === "string")) return false;
  const shipped = bundledNames();
  return names.every(n => shipped.has(n)) && [...names].sort().join("\n") === names.join("\n") && new Set(names).size === names.length
    && text === JSON.stringify(names, null, 2) + "\n";
};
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
function stripMcp(text: string, instanceDir: string, kiro: boolean): unknown {
  let doc: unknown;
  try { doc = JSON.parse(text); } catch { return undefined; }
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) return undefined;
  const out = { ...(doc as Record<string, unknown>) };
  const ours = (key: string, v: unknown): boolean => {
    if (kiro) {
      if (!v || typeof v !== "object" || Array.isArray(v)) return false;
      const { command, args, ...other } = v as Record<string, unknown>;
      if (typeof command !== "string" || Object.keys(other).length) return false;
      const instance = basename(instanceDir);
      if (command === join(instanceDir, "kiro-mcp-wrapper")) return key === kiroServerKey("agend", instance) && args === undefined;
      const wrapper = /^mcp-wrapper-([A-Za-z0-9_][A-Za-z0-9_.-]{0,99})\.sh$/.exec(basename(command));
      const server = wrapper?.[1];
      return !!server && !server.includes("..") && command === kiroWrapperPath(instanceDir, server) &&
        key === kiroServerKey(server, instance) && Array.isArray(args) && args.length === 0;
    }
    const s = JSON.stringify(v) ?? "";
    // The folder itself or a path inside it ("…/dev" never matches "…/dev-2/…").
    return s.includes(`${instanceDir}/`) || s.includes(JSON.stringify(instanceDir)) || s.includes("AGEND_GROK_MCP_DIR");
  };
  for (const key of kiro ? ["mcpServers"] : ["mcpServers", "mcp"]) {
    const servers = out[key];
    if (!servers || typeof servers !== "object" || Array.isArray(servers)) continue;
    const kept = Object.fromEntries(Object.entries(servers as Record<string, unknown>).filter(([name, v]) => !ours(name, v)));
    if (Object.keys(kept).length) out[key] = kept; else delete out[key];
  }
  if (kiro) return out;
  if (Array.isArray(out.instructions)) {
    const kept = out.instructions.filter(p => !(typeof p === "string" && (p === instanceDir || p.startsWith(`${instanceDir}/`))));
    if (kept.length) out.instructions = kept; else delete out.instructions;
  }
  delete out.$schema;
  return out;
}

const stable = (v: unknown): string => JSON.stringify(v, (_k, x) => x && typeof x === "object" && !Array.isArray(x)
  ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => a.localeCompare(b))) : x);

const MAX_MANAGED_BYTES = 4 * 1024 * 1024;

// Never open a special file to classify it. Recheck the descriptor after open, and bound
// the read itself so a concurrent append cannot turn a small stat into an unbounded read.
async function managedBytes(path: string): Promise<Buffer> {
  const before = await lstat(path);
  if (!before.isFile() || before.size > MAX_MANAGED_BYTES) throw new Error("Not a managed file");
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const current = await handle.stat();
    if (!current.isFile() || current.dev !== before.dev || current.ino !== before.ino || current.size !== before.size)
      throw new Error("File changed during inspection");
    const buffer = Buffer.alloc(current.size + 1);
    let offset = 0;
    while (offset < buffer.length) {
      const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset !== current.size) throw new Error("File changed during read");
    return buffer.subarray(0, offset);
  } finally { await handle.close(); }
}

/** The only value sent back to the page. Do not expose paths, file hashes or the index.
 * The worktree root is renamed for the last comparison, so bind its identity rather than its name or ctime. */
async function discardPreview(path: string, identity: string[], entries: string[]): Promise<string> {
  const root = await lstat(path, { bigint: true });
  if (!root.isDirectory()) throw new Error("Invalid worktree");
  const git = async (...args: string[]) => (await run("git", ["-C", path, ...args],
    { timeout: GIT_TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024, encoding: "buffer" })).stdout;
  const head = await git("rev-parse", "--verify", "HEAD");
  const index = await git("diff", "--cached", "--raw", "--no-abbrev", "--no-renames", "-z");
  const parts = [JSON.stringify(identity), String(root.dev), String(root.ino), sha256(head), sha256(index)];
  let remaining = 32 * 1024 * 1024;
  for (const entry of entries) {
    const file = entry.slice(3);
    if (file.includes("\uFFFD")) throw new Error("Unreadable path");
    const full = join(path, file);
    parts.push(entry);
    const stat = await lstat(full, { bigint: true }).catch((err: NodeJS.ErrnoException) => {
      if (err.code === "ENOENT" && entry.slice(0, 2).includes("D")) return null;
      throw err;
    });
    if (!stat) { parts.push("deleted"); continue; }
    if (!stat.isFile() || (remaining -= Number(stat.size)) < 0) throw new Error("Unbounded worktree entry");
    parts.push(String(stat.dev), String(stat.ino), String(stat.mode), String(stat.size),
      String(stat.ctimeNs), String(stat.mtimeNs), sha256(await managedBytes(full)));
  }
  return sha256(JSON.stringify(parts));
}

const PRIVATE_PATH = /(?:^|\/)(?:\.env[^/]*|[^/]*\.(?:pem|key|p12|pfx)|id_[^/]*|credentials[^/]*|\.ssh|\.aws|\.npmrc|\.netrc)(?:\/|$)/i;

/**
 * The agent's worktree and what deleting it would discard, or null when the agent has no worktree of its own (no
 * `worktree_source`) or its folder is already gone (nothing left to lose). `instanceDir` is the agent's AgEnD folder,
 * which AgEnD's MCP entries name.
 */
export async function worktreeChanges(config: { worktree_source?: string; working_directory?: string; agent_nonce?: string },
  instanceDir: string, commitPaths?: string[], preview = false): Promise<WorktreeState | null> {
  const path = config.working_directory;
  if (!config.worktree_source || !path || !existsSync(path)) return null;
  try {
    // -z: paths raw (no quoting), one NUL-ended entry each; --no-renames: one path per entry; every untracked file, so
    // AgEnD's own files can be told apart from a person's new files beside them.
    // --ignore-submodules=none: a submodule's own changes count even where its config says to ignore them (#5082 r4).
    const { stdout } = await run("git", ["-C", path, "status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all", "--ignore-submodules=none"],
      { timeout: GIT_TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024, encoding: "utf8" });
    // `HEAD:<file>` the committed copy, `:<file>` the staged one.
    const show = async (spec: string): Promise<string> =>
      String((await run("git", ["-C", path, "show", spec], { timeout: GIT_TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024, encoding: "utf8" })).stdout);
    const agendOwned = async (code: string, file: string): Promise<boolean> => {
      if (code.includes("D")) return false;                 // a deleted file is never AgEnD's doing
      // A staged copy is something a person did (AgEnD never stages): it counts, whatever the path.
      const staged = code[0] !== " " && code[0] !== "?";
      // Whole files AgEnD writes: its bytes, exactly, or the person's.
      const hashes = staged ? [] : agendWrittenHashes(instanceDir, file);
      if (!hashes.length && !SKILLS.test(file) && !KIRO_RECORDED.some(re => re.test(file)) &&
          !KIRO_STEERING.test(file) && !INSTRUCTION_FILES.has(file) && !MCP_FILES.has(file)) return false;
      const bytes = await managedBytes(join(path, file));
      const oneOf = (texts: Set<string>): boolean => { return [...texts].some(t => bytes.equals(Buffer.from(t, "utf8"))); };
      // M-4350 PR 2: a file AgEnD recorded writing (a sub-topic's copies of its parent's soul.md and skills, §8.1), while
      // its bytes are still one of those writes.
      if (hashes.length && hashes.includes(sha256(bytes))) return true;
      const skill = SKILLS.exec(file);
      if (skill) {
        if (staged) return false;
        if (skill[3] === undefined) return skill[2] === ".agend-managed-skills.json" && isManifest(bytes.toString("utf8"));
        return skill[3] === "SKILL.md" && oneOf(skillImages(skill[2]!));
      }
      const recorded = KIRO_RECORDED.map(re => re.exec(file)).find(Boolean);
      if (recorded) return !staged && agendWrittenHashes(instanceDir, recorded[1]!).includes(sha256(bytes));
      const steering = KIRO_STEERING.exec(file);
      if (steering && !INSTRUCTION_FILES.has(file)) return !staged && oneOf(steeringImages(steering[1]!));
      // The copies to judge: the worktree's, and the index's when something is staged ("A"/"M" in the first column).
      // They must match the committed copy (none for a new file) once AgEnD's own parts are taken out.
      const isNew = code === "??" || code[0] === "A";
      const copies = async (): Promise<string[]> => [bytes.toString("utf8"), ...(staged ? [await show(`:${file}`)] : [])];
      if (INSTRUCTION_FILES.has(file)) {
        const base = isNew ? "" : stripBlocks(await show(`HEAD:${file}`));
        return (await copies()).every(text => stripBlocks(text) === base);
      }
      if (MCP_FILES.has(file)) {
        const kiro = file === ".kiro/settings/mcp.json";
        const base = isNew ? {} : stripMcp(await show(`HEAD:${file}`), instanceDir, kiro);
        if (base === undefined) return false;
        return (await copies()).every(text => { const now = stripMcp(text, instanceDir, kiro); return now !== undefined && stable(now) === stable(base); });
      }
      return false;
    };
    let changes = 0;
    const entries: string[] = [];
    const counted = new Set<string>();
    for (const entry of String(stdout).split("\0")) {
      if (entry.length < 4) continue;
      let ours = false;
      try { ours = await agendOwned(entry.slice(0, 2), entry.slice(3)); } catch { /* unreadable: it counts */ }
      if (ours) continue;
      changes++;
      if (preview) entries.push(entry);
      const file = entry.slice(3);
      counted.add(file);
      if (!commitPaths || PRIVATE_PATH.test(file) || file.includes("\uFFFD")) continue;
      // Mixed instruction/config files can contain a local launcher even after a person edited them.
      if (MCP_FILES.has(file) || INSTRUCTION_FILES.has(file) || KIRO_RECORDED.some(re => re.test(file))) continue;
      if (entry[0] !== " " && entry[0] !== "?") {
        // Do not overwrite a partially staged edit with the working copy or stage an unresolved merge.
        if (entry[1] !== " " || !["A", "M"].includes(entry[0]!)) continue;
        // A staged managed file counts for deletion, but must not ride an automatic commit.
        try { if (await agendOwned("??", file)) continue; } catch { continue; }
      }
      const stat = await lstat(join(path, file)).catch(() => null);
      if ((stat?.isFile() && stat.size <= MAX_MANAGED_BYTES) || (!stat && entry.startsWith(" D"))) commitPaths.push(file);
    }
    // An initialized submodule counts even when clean: its repository (branches and commits made there included) would
    // go with the worktree, and git itself never removes a worktree holding one.
    if (existsSync(join(path, ".gitmodules"))) {
      const { stdout: subs } = await run("git", ["-C", path, "submodule", "status"], { timeout: GIT_TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024, encoding: "utf8" });
      for (const line of String(subs).split("\n")) {
        const sub = /^[ +U][0-9a-f]+ (.+?)(?: \(.*\))?$/.exec(line);
        if (preview && sub) throw new Error("Cannot preview a nested repository");
        if (sub && !counted.has(sub[1]!)) { changes++; counted.add(sub[1]!); }
      }
    }
    if (preview && changes) return { path, changes,
      preview: await discardPreview(path, [instanceDir, config.worktree_source, config.agent_nonce ?? ""], entries) };
    return { path, changes };
  } catch {
    return { path, changes: null };
  }
}
