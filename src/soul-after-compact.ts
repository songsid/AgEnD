/**
 * M-4553 (#5301): after an agent's conversation is compacted, AgEnD tells it to read its soul.md before it goes on — an
 * opt-in per agent (`reread_soul_after_compact`, off by default). The reminder is a system notice through the normal
 * delivery path (it waits for an idle agent, never typed into a running turn), one per compaction (its source key), and
 * nothing when the agent keeps no soul.md (or declined one: soul.declined).
 */
import { existsSync, statSync } from "node:fs";
import { join } from "node:path";

/**
 * Backends whose own compactions AgEnD sees (the daemon's `compaction` event, from the transcript): Claude Code's
 * `compact_boundary` (automatic and /compact) and Codex's rollout. Elsewhere only an AgEnD /compact is known; Details says so.
 */
export const COMPACTION_VISIBLE_BACKENDS: ReadonlySet<string> = new Set(["claude-code", "codex"]);
export function compactionVisible(backend: string | undefined): boolean { return COMPACTION_VISIBLE_BACKENDS.has(backend ?? "claude-code"); }

/** The agent keeps a soul.md in its working directory (a regular file), and did not decline one. */
export function soulMemoryKept(workingDirectory: string | undefined): boolean {
  if (!workingDirectory) return false;
  try {
    if (existsSync(join(workingDirectory, "soul.declined"))) return false;
    return statSync(join(workingDirectory, "soul.md")).isFile();
  } catch { return false; }
}

/** The notice, in the Memory guidance's words (agent-facing, English like the rest of the fleet's agent text). */
export const SOUL_AFTER_COMPACT_NOTICE =
  "[AgEnD] Your conversation was just compacted. Before you continue, read soul.md in your working directory: it holds your current state, rules and history that the summary may have left out.";
