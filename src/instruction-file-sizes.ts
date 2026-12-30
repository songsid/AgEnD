/** Measure startup instructions without returning file contents to the dashboard. */
import { existsSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { codexMetadataHomes } from "./backend/codex-metadata.js";
import { AGY_RULE_FILE_MAX_BYTES, CODEX_PROJECT_DOC_MAX_BYTES, measureInstructions, type Budget } from "./instruction-limits.js";
export { AGY_RULE_FILE_MAX_BYTES, CODEX_PROJECT_DOC_MAX_BYTES };
import { join } from "node:path";
import { claudeConfigDirFor, claudeMemoryRoot, claudeProfileConfigDir, claudeProjectKey } from "./backend/claude-code.js";
import { isUnsupportedHomeRef, resolveFileRefPath, systemPromptParts } from "./prompt-file-ref.js";
import type { InstanceConfig } from "./types.js";

/** One file (or inline text) loaded every session. */
export interface InstructionFile {
  /** What the page calls it: a file name relative to the working directory, or a fixed label. */
  label: string;
  /** "file" — a project instructions file; "memory" — the CLI's own memory index; "inline" — text kept in fleet.yaml. */
  kind: "file" | "memory" | "inline";
  bytes: number;
  /** Legacy Details clients only compare bytes with this value. */
  limit?: number;
  budgets?: Budget[];
  uncertain?: boolean;
  /** Set when the CLI itself stops reading at `limit` (the rest is never seen). */
  truncates?: true;
  /**
   * The file this text is already part of (AGENTS.md, where the CLI's fleet instructions are appended): shown for
   * reference, never added to the total again.
   */
  includedIn?: string;
}

export interface InstructionFileSizes {
  files: InstructionFile[];
  total: number;
  /** Bytes at which one file is flagged. */
  warnBytes: number;
  soulBytes?: number;
  incomplete?: boolean;
}

/** Per file. The total is shown, never flagged on its own. */
export const INSTRUCTION_FILE_WARN_BYTES = 50 * 1024;
/**
 * The instructions file each CLI reads from its working directory — the one General's instructions are written to
 * (fleet-manager.ts uses this table) — and whether AgEnD's fleet instructions (Agent instructions and "Owner and routine
 * operations" included) are appended to that same file inside a marker block (`appendWithMarker`): then they are part of
 * its size and not counted again. Claude Code and OpenCode read them from a separate fleet-instructions.md; Kiro from
 * its agent prompt.
 */
export const INSTRUCTIONS_FILE: Readonly<Record<string, { file: string; embedsFleetInstructions: boolean; maxBytes?: number }>> = Object.freeze({
  "claude-code": { file: "CLAUDE.md", embedsFleetInstructions: false },
  "codex": { file: "AGENTS.md", embedsFleetInstructions: true, maxBytes: CODEX_PROJECT_DOC_MAX_BYTES },
  "opencode2": { file: "AGENTS.md", embedsFleetInstructions: false },
  "opencode": { file: "AGENTS.md", embedsFleetInstructions: false },
  "kiro-cli": { file: ".kiro/steering/project.md", embedsFleetInstructions: false },
  // Grok reads AGENTS.md project docs; agy reads .agents/AGENTS.md (board 0340ec89: not the lowercase name).
  "grok": { file: "AGENTS.md", embedsFleetInstructions: true },
  // muse init scaffolds AGENTS.md and the binary reads it as project rules.
  "muse": { file: "AGENTS.md", embedsFleetInstructions: true },
  "antigravity": { file: ".agents/AGENTS.md", embedsFleetInstructions: true, maxBytes: AGY_RULE_FILE_MAX_BYTES },
  "mock": { file: "CLAUDE.md", embedsFleetInstructions: false },
});
function fileSize(path: string): number | null {
  try { const st = statSync(path); return st.isFile() ? st.size : null; }
  catch { return null; }
}

export function confirmedLoss(report: InstructionFileSizes): boolean {
  return report.files.some(f => !f.uncertain && f.budgets?.some(b =>
    b.status === "over" && b.effect !== "guide" && !b.shared));
}

/** Only a complete negative scan may re-arm a persisted warning. */
export function instructionLossState(report: InstructionFileSizes): boolean | undefined {
  if (confirmedLoss(report)) return true;
  if (report.incomplete || report.files.some(file => file.uncertain)) return undefined;
  return false;
}

/** Every file this agent's CLI loads at the start of a session, that exists. `home` is for tests. */
export function instructionFileSizes(inst: Partial<InstanceConfig>, backend: string, opts: { home?: string; instanceDir?: string } = {}): InstructionFileSizes {
  const files: InstructionFile[] = [];
  let incomplete = false;
  const cwd = typeof inst.working_directory === "string" ? inst.working_directory : "";
  const entry = INSTRUCTIONS_FILE[backend] ?? INSTRUCTIONS_FILE["claude-code"]!;
  // Where AgEnD's fleet instructions land: inside the project file (then counted there), or a file of their own.
  const embeddedIn = cwd && entry.embedsFleetInstructions ? entry.file : undefined;
  const add = (label: string, kind: InstructionFile["kind"], bytes: number | null) => {
    if (bytes !== null) files.push({ label, kind, bytes, ...(embeddedIn ? { includedIn: embeddedIn } : {}) });
  };

  if (cwd) {
    let home = opts.home;
    let memoryDir: string | undefined;
    if (backend === "claude-code") {
      home ??= claudeConfigDirFor(claudeProfileConfigDir(inst.backend_options?.["claude-code"] as Record<string, unknown> | undefined));
      memoryDir = join(home, "projects", claudeProjectKey(claudeMemoryRoot(cwd)), "memory");
    } else if (backend === "codex" && !home && opts.instanceDir) {
      const { isolatedHome, sharedHome } = codexMetadataHomes(opts.instanceDir);
      home = existsSync(isolatedHome) ? isolatedHome : sharedHome;
    } else if (backend === "kiro-cli" && opts.instanceDir) home ??= join(homedir(), ".kiro");
    else if (backend === "grok" && opts.instanceDir) home ??= join(homedir(), ".grok");
    else if (backend.startsWith("opencode") && opts.instanceDir) home ??= join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "opencode");
    const scan = measureInstructions(cwd, backend, home, memoryDir);
    incomplete = scan.incomplete;
    for (const row of scan.rows) {
      const bytes = row.budgets?.find(b => b.unit === "bytes" && !b.shared && b.effect === "truncate");
      files.push({ label: row.label, kind: row.memory ? "memory" : "file", bytes: row.bytes,
        ...(row.budgets ? { budgets: row.budgets } : {}),
        ...(row.uncertain ? { uncertain: true } : {}),
        ...(bytes && backend !== "claude-code" ? { limit: bytes.max, truncates: true as const } : {}) });
    }
  }

  // Agent instructions: inline text counts as it is; each `file:` part is the file it names.
  const sp = typeof inst.systemPrompt === "string" ? inst.systemPrompt : "";
  if (sp.trim()) {
    const parts = systemPromptParts(sp);
    if (parts.some((p) => p.startsWith("file:"))) {
      for (const part of parts) {
        if (!part.startsWith("file:")) { add("Agent instructions", "inline", Buffer.byteLength(part, "utf8")); continue; }
        const ref = part.slice(5);
        if (!cwd || isUnsupportedHomeRef(ref)) continue;
        add(ref, "file", fileSize(resolveFileRefPath(ref, cwd)));
      }
    } else {
      add("Agent instructions", "inline", Buffer.byteLength(sp, "utf8"));
    }
  }
  const ops = typeof inst.operations === "string" ? inst.operations : "";
  if (ops.trim()) add("Owner and routine operations", "inline", Buffer.byteLength(ops, "utf8"));

  const soulBytes = cwd ? fileSize(join(cwd, "soul.md")) : null;
  return { files, ...(incomplete ? { incomplete } : {}), ...(soulBytes === null ? {} : { soulBytes }), total: files.reduce((n, f) => n + (f.includedIn ? 0 : f.bytes), 0), warnBytes: INSTRUCTION_FILE_WARN_BYTES };
}
