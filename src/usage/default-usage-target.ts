import { readClaudeCredentialSelection } from "../claude-credential-launch.js";

// This is a usage target, never a credential profile. '@' is outside the profile
// grammar. Each vault revision has its own sign-in, reservation and cache key.
export function isDefaultUsageTarget(key: string): boolean {
  return /^@default-[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}-[1-9][0-9]{0,15}$/.test(key);
}

export function storedDefaultUsageTarget(m: ReturnType<typeof readClaudeCredentialSelection>): string | null {
  if (m?.source !== "managed" || m.kind !== "setup-token") return null;
  const key = `@default-${m.id}-${m.revision}`;
  if (!isDefaultUsageTarget(key)) throw new Error("invalid Default credential metadata");
  return key;
}

export function defaultUsageTarget(home: string): string | null {
  if (process.platform === "darwin") return null;
  try {
    const m = readClaudeCredentialSelection(home, null);
    if (m?.state === "needs-replacement" || m?.state === "not-connected") return null;
    return storedDefaultUsageTarget(m);
  } catch { return null; }
}
