/**
 * S-1599 (#6237): where the CLI an agent moved away from keeps the transcript of its last conversation, for the handover
 * note. Only a regular file of this working directory is named. Classic Kiro keeps its conversations in the database that
 * also holds its login, and OpenCode in a database of its own: those are never named.
 */
import { lstat, readdir, readFile, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join, resolve, sep } from "node:path";
import { existingAntigravityAgentHome } from "./backend/antigravity-home.js";
import { newestResumableRollout } from "./backend/codex-session-lookup.js";
import { kasBucket, kiroHome, listKasSessions } from "./backend/kiro-kas-store.js";
import { museSessionCwd, museSessionDirs, readFileHeadSync } from "./backend/muse.js";
import { antigravityTranscriptPath, grokUpdatesPath } from "./log-transcript-paths.js";

export interface OldTranscript { readonly path: string; readonly bytes: number }

const KIRO_METADATA_READS = 500;

/** Newest first; a file that is gone is left out. */
async function byActivity(paths: readonly string[]): Promise<Array<{ path: string; at: number }>> {
  const rows = await Promise.all(paths.map(async path => { try { return { path, at: (await stat(path)).mtimeMs }; } catch { return null; } }));
  return rows.filter(r => r !== null).sort((a, b) => b.at - a.at);
}

async function claudeTranscript(instanceDir: string, configDirs: readonly string[]): Promise<string | null> {
  // The status line file is this agent's own: the path is the session it last had, whichever account it was on.
  const { transcript_path: path } = JSON.parse(await readFile(join(instanceDir, "statusline.json"), "utf8")) as { transcript_path?: unknown };
  if (typeof path !== "string" || !/^[0-9a-f-]{36}\.jsonl$/i.test(basename(path))) return null;
  // The agent can write that file too: only a transcript in one of Claude Code's own folders counts.
  const real = await realpath(path);
  for (const dir of configDirs) {
    const projects = await realpath(join(dir, "projects")).catch(() => null);
    if (projects && real.startsWith(projects + sep)) return path;
  }
  return null;
}

/** The TUI's store (one metadata file per session) and V3's (one folder per session): whichever was active last. */
async function kiroTranscript(cwd: string, home: string): Promise<string | null> {
  const found: string[] = [];
  const cli = join(home, "sessions", "cli");
  const names = await readdir(cli).catch(() => [] as string[]);
  const metadata = await byActivity(names.filter(n => n.endsWith(".json")).map(n => join(cli, n)));
  for (const { path } of metadata.slice(0, KIRO_METADATA_READS)) {
    try {
      const meta = JSON.parse(await readFile(path, "utf8")) as { cwd?: unknown; session_created_reason?: unknown };
      if (meta.cwd !== cwd || meta.session_created_reason === "subagent") continue;
      found.push(path.replace(/\.json$/, ".jsonl"));
      break;
    } catch { /* being written, or not a session */ }
  }
  const v3 = listKasSessions(cwd, { KIRO_HOME: home } as NodeJS.ProcessEnv)[0];
  if (v3) found.push(join(home, "sessions", kasBucket(cwd), v3.id, "messages.jsonl"));
  return (await byActivity(found))[0]?.path ?? null;
}

async function museTranscript(cwd: string, home: string): Promise<string | null> {
  const logs = await byActivity(museSessionDirs(join(home, ".local", "share", "muse", "sessions")).map(dir => join(dir, "session.jsonl")));
  for (const { path } of logs) if (museSessionCwd(readFileHeadSync(path, 65_536) ?? "") === cwd) return path;
  return null;
}

/** The transcript of `backend`'s last conversation in `cwd`, or null when there is none that can be read as a file. `claudeDirs`: the config folders of the accounts it may have run on. */
export async function oldTranscript(backend: string, cwd: string, instanceDir: string, env: { home?: string; codexHome?: string; kiroHome?: string; claudeDirs?: readonly string[] } = {}): Promise<OldTranscript | null> {
  const home = env.home ?? homedir();
  try {
    let path: string | null = null;
    switch (backend) {
      case "claude-code": path = await claudeTranscript(instanceDir, env.claudeDirs ?? [join(home, ".claude")]); break;
      case "codex": path = newestResumableRollout(join(resolve(env.codexHome ?? (process.env.CODEX_HOME?.trim() || join(home, ".codex"))), "sessions"), cwd)?.path ?? null; break;
      case "grok": path = grokUpdatesPath(cwd, home); break;
      case "antigravity": path = antigravityTranscriptPath(cwd, home, existingAntigravityAgentHome(instanceDir)) ?? antigravityTranscriptPath(cwd, home); break;
      case "muse": path = await museTranscript(cwd, home); break;
      case "kiro-cli": path = await kiroTranscript(cwd, env.kiroHome ?? (env.home ? join(home, ".kiro") : kiroHome())); break;
      default: return null;
    }
    if (!path) return null;
    const file = await lstat(path);
    return file.isFile() && file.size > 0 ? { path, bytes: file.size } : null;
  } catch { return null; }
}
