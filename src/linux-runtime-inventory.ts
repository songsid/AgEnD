import { credentialHint, profileReasons, type ProfileReason } from "./linux-runtime-profile.js";
import type { LinuxRuntimeTarget } from "./linux-runtime.js";
import { linuxAdapters } from "./linux-runtime-identity.js";

export type LinuxBackend = LinuxRuntimeTarget["backend"];
const launcherReasons = ["cli-unavailable", "rebind-required", "rebind-required:downgrade", "rebind-required:outside-root"] as const;
export interface LinuxInventory {
  accounts: { backend: LinuxBackend; name: string; status: "missing" | "unknown" | "signed-out" | "ready"; writable: boolean;
    reason?: ProfileReason | typeof launcherReasons[number] | "status-unknown" | "signed-out"; hint?: string }[];
  roots: { id: string; writable: boolean }[];
}

export function localLabel(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9_-]{0,47}$/.test(value);
}

function exact(input: unknown, keys: string[]): input is Record<string, unknown> {
  return !!input && typeof input === "object" && !Array.isArray(input)
    && Object.keys(input).length === keys.length && keys.every(k => Object.hasOwn(input, k));
}

/** The names are target-local aliases. Paths, account identities and probe output stay there. */
export function validInventory(value: unknown): value is LinuxInventory {
  if (!exact(value, ["accounts", "roots"]) || !Array.isArray(value.accounts) || !Array.isArray(value.roots)
    || value.accounts.length > 16 || value.roots.length > 16) return false;
  const accounts = new Set<string>(), roots = new Set<string>();
  for (const row of value.accounts) {
    const keys = ["backend", "name", "status", "writable"];
    // Keep accepting earlier targets without diagnostics. No free-form target text.
    if (Object.hasOwn(row ?? {}, "reason")) {
      keys.push("reason");
      const reason = row.reason;
      if (!(row.status === "missing" && launcherReasons.some(r => reason === r) ||
          row.status === "signed-out" && reason === "signed-out" ||
          row.status === "unknown" && (reason === "status-unknown" || profileReasons.some(r => r === reason)))) return false;
      if (reason === "credential-permissions") {
        if (row.hint !== credentialHint) return false;
        keys.push("hint");
      }
    }
    if (!exact(row, keys) ||
        !linuxAdapters.some(cli => cli === row.backend) || !localLabel(row.name) ||
        typeof row.writable !== "boolean" || typeof row.status !== "string" ||
        !["missing", "unknown", "signed-out", "ready"].includes(row.status)) return false;
    accounts.add(row.backend + "/" + row.name);
  }
  for (const row of value.roots) {
    if (!exact(row, ["id", "writable"]) || !localLabel(row.id) || typeof row.writable !== "boolean") return false;
    roots.add(row.id);
  }
  return accounts.size === value.accounts.length && roots.size === value.roots.length;
}
