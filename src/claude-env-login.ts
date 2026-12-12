import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";

export function claudeUserSettings(env: NodeJS.ProcessEnv, home: string): string {
  return join(env.CLAUDE_CONFIG_DIR?.trim() || join(home, ".claude"), "settings.json");
}

/** Default host login only. Report presence without retaining the credential or logging parse errors. */
export function hasClaudeEnvToken(env: NodeJS.ProcessEnv = process.env, home = homedir()): boolean {
  if (env.CLAUDE_CODE_OAUTH_TOKEN?.trim()) return true;
  try {
    const file = claudeUserSettings(env, home);
    const st = statSync(file);
    if (!st.isFile() || st.size > 1024 * 1024) return false;
    const token = JSON.parse(readFileSync(file, "utf8"))?.env?.CLAUDE_CODE_OAUTH_TOKEN;
    return typeof token === "string" && token.trim().length > 0;
  } catch { return false; }
}
