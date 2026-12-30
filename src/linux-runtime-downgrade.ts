import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { getLocale } from "./locale.js";
import { compareSemver } from "./update-check.js";
import { loadYamlKeepingIds } from "./yaml-id-safe.js";

function map(value: unknown): Record<string, unknown> {
  if (value == null) return {};
  if (typeof value !== "object" || Array.isArray(value)) throw Error("Invalid Fleet mapping");
  return value as Record<string, unknown>;
}

// Read the written configuration, including YAML merges, without normalizing
// an unsupported runtime to a local agent or resolving paths on this host.
function hasAssignments(directory: string): boolean {
  const path = join(directory, "fleet.yaml");
  let file;
  try { file = lstatSync(path); }
  catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw err;
  }
  if (!file.isFile()) throw Error("Expected a regular Fleet configuration");
  const fleet = map(loadYamlKeepingIds(readFileSync(path, "utf8")));
  const defaults = map(fleet.defaults);
  return defaults.runtime === "linux" || Object.values(map(fleet.instances)).some(row => map(row).runtime === "linux");
}

/** Old readers may run an unknown location locally. A pairing alone is fine.
 * Go back would replace the live configuration, so inspect both sides. */
export function linuxAssignmentRefusal(home: string, snapshotTree?: string): string | null {
  try {
    if (!hasAssignments(home) && (!snapshotTree || !hasAssignments(snapshotTree))) return null;
    return getLocale() === "zh-TW"
      ? "舊版無法在已配對的 Linux 電腦上執行 Agent。請先把這些 Agent 移到 AgEnD 電腦或 Windows 電腦。要退回的備份裡如果仍有 Agent 在 Linux 電腦上，請保留目前版本。"
      : "Older versions can't run agents on paired Linux computers. Move those agents to the AgEnD computer or a Windows computer first. If the backup you're going back to still has agents on Linux computers, keep this version.";
  } catch {
    return getLocale() === "zh-TW"
      ? "無法確認 Fleet 設定中是否有 Agent 使用已配對的 Linux 電腦。請檢查 fleet.yaml 後再試一次。"
      : "Couldn't check the Fleet configuration for paired Linux agents. Check fleet.yaml before trying again.";
  }
}

/** An unresolved tag can select an older package too, even with --force. */
export function linuxInstallRefusal(home: string, installed: string, target: string | null): string | null {
  const order = target === null ? null : compareSemver(target, installed);
  return order !== null && order >= 0 ? null : linuxAssignmentRefusal(home);
}
