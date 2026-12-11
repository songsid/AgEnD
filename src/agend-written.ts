/**
 * M-4350 (#5082 review r3): a record of the whole files AgEnD writes into a workspace that can't be recomputed later
 * (kiro's per-agent files: they embed the agent's instructions). Each path keeps the sha256 of its last few writes, so a
 * file is AgEnD's only while its bytes are one of them, whatever its name. Kept in the agent's own instance folder.
 * Best effort on both sides: a write that can't be recorded is simply not provably AgEnD's (it then counts as the
 * person's), and nothing here ever throws into the writer.
 */
import { createHash } from "node:crypto";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";

const LEDGER = "agend-written.json";
const KEEP = 4;   // a V3 `.bak` is an earlier copy of the agent file: the last few writes cover it

export const sha256 = (bytes: string | Buffer): string => createHash("sha256").update(bytes).digest("hex");

function read(instanceDir: string): Record<string, string[]> {
  const out: Record<string, string[]> = Object.create(null) as Record<string, string[]>;
  try {
    const parsed: unknown = JSON.parse(readFileSync(join(instanceDir, LEDGER), "utf8"));
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      for (const [k, v] of Object.entries(parsed)) if (Array.isArray(v)) out[k] = v.filter((h): h is string => typeof h === "string");
    }
  } catch { /* none yet, or unreadable: nothing is recorded */ }
  return out;
}

/** Record that AgEnD wrote `bytes` at `file` (inside `workDir`). */
export function recordAgendWrite(instanceDir: string, workDir: string, file: string, bytes: string | Buffer): void {
  try {
    const key = relative(workDir, file);
    if (!key || key.startsWith("..")) return;
    const all = read(instanceDir), hash = sha256(bytes);
    all[key] = [hash, ...(all[key] ?? []).filter(h => h !== hash)].slice(0, KEEP);
    const path = join(instanceDir, LEDGER), tmp = `${path}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(all) + "\n");
    renameSync(tmp, path);
  } catch { /* not recorded: the file then counts as the person's */ }
}

/** The hashes AgEnD recorded for a workspace-relative path. */
export function agendWrittenHashes(instanceDir: string, key: string): readonly string[] {
  return read(instanceDir)[key] ?? [];
}
