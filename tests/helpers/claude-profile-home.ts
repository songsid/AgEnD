import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, vi } from "vitest";

// Vitest's AGEND_HOME is shared on disk across suites. Even a mocked managed
// launch prepares a profile there, and usage enumerates every profile folder.
export function useIsolatedClaudeProfileHome() {
  beforeAll(() => {
    const root = mkdtempSync(join(tmpdir(), "agend-test-claude-profile-"));
    vi.stubEnv("AGEND_HOME", join(root, "agend"));
    vi.stubEnv("CLAUDE_CONFIG_DIR", join(root, "claude"));
    return () => {
      vi.unstubAllEnvs();
      rmSync(root, { recursive: true, force: true });
    };
  });
}
