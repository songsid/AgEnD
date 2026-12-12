import { readFileSync } from "node:fs";
import { basename, isAbsolute, join } from "node:path";
import { atomicWriteFileSync } from "./atomic-write.js";
import { getAgendHome } from "./paths.js";

export const CODEX_HOST_SELECTION_FILE = "codex-host-selection.json";

export interface CodexHostSelection {
  binary: string;
  npmBinary: string | null;
}

function validBinary(path: unknown): path is string {
  return typeof path === "string" && isAbsolute(path) && basename(path) === "codex" && !/[\u0000-\u001f]/.test(path);
}

export function codexHostSelection(dataDir = process.env.AGEND_FLEET_DATA_DIR || getAgendHome()): CodexHostSelection | null {
  if (process.platform === "win32") return null;
  try {
    const record = JSON.parse(readFileSync(join(dataDir, CODEX_HOST_SELECTION_FILE), "utf8"));
    if (record?.v === 1 && validBinary(record.binary) && (record.npmBinary === null || validBinary(record.npmBinary))) {
      return { binary: record.binary, npmBinary: record.npmBinary };
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
  }
  // Losing or corrupting the selected launcher must not silently switch the fleet back to npm.
  return { binary: join(dataDir, CODEX_HOST_SELECTION_FILE, "codex"), npmBinary: null };
}

export function saveCodexHostSelection(dataDir: string, selection: CodexHostSelection): void {
  atomicWriteFileSync(join(dataDir, CODEX_HOST_SELECTION_FILE), JSON.stringify({ v: 1, ...selection }) + "\n", { mode: 0o600 });
}
