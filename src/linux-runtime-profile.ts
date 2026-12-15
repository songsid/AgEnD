/** Local metadata only. Never open credential files or send their paths to Fleet. */
import { accessSync, constants, lstatSync, realpathSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import type { LinuxBackend } from "./linux-runtime-inventory.js";

export const credentialHint = "Check that you own the credential file, then run chmod 600 on it.";
export const profileReasons = ["profile-unavailable", "unsafe-profile", "unsafe-credential", "credential-permissions"] as const;
export type ProfileReason = typeof profileReasons[number];

export function profileIssue(backend: LinuxBackend, path: string, uid: number, optional = false): ProfileReason | undefined {
  try {
    const st = lstatSync(path, { throwIfNoEntry: false });
    if (!st) return optional ? undefined : "profile-unavailable";
    if (!isAbsolute(path) || path === "/" || !st.isDirectory() || st.uid !== uid ||
        (st.mode & 0o022) || realpathSync.native(path) !== path) return "unsafe-profile";
    accessSync(path, constants.R_OK | constants.X_OK);
  } catch { return "profile-unavailable"; }
  try {
    const file = lstatSync(join(path, backend === "codex" ? "auth.json" : ".credentials.json"), { throwIfNoEntry: false });
    if (!file) return;
    if (!file.isFile() || file.nlink !== 1) return "unsafe-credential";
    if (file.uid !== uid || (file.mode & 0o077)) return "credential-permissions";
  } catch { return "unsafe-credential"; }
}

export function profileDiagnostic(reason: ProfileReason) {
  return reason === "credential-permissions" ? { reason, hint: credentialHint } : { reason };
}

export function doctorProfiles(home: string, uid: number) {
  const issues: ({ backend: LinuxBackend } & ReturnType<typeof profileDiagnostic>)[] = [];
  function check(backend: LinuxBackend, override: string | undefined, folder: string) {
    const reason = profileIssue(backend, override || join(home, folder), uid, !override);
    if (reason) issues.push({ backend, ...profileDiagnostic(reason) });
  }
  check("claude-code", process.env.CLAUDE_CONFIG_DIR, ".claude");
  check("codex", process.env.CODEX_HOME, ".codex");
  return issues;
}
