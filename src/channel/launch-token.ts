/**
 * M-4232: the per-launch token the connector presents in mcp_ready. A backend whose CLI passes its own environment on
 * to every child (Antigravity) must not carry the token itself: it carries the path of a 0600 file in the instance
 * directory instead, and the connector reads the token from there. The connector takes the token once at start and
 * removes both variables from its own environment, so nothing it starts inherits them.
 */
import { lstatSync, readFileSync, rmSync } from "node:fs";
import { atomicWriteFileSync } from "../atomic-write.js";

export const LAUNCH_TOKEN_ENV = "AGEND_LAUNCH_TOKEN";
export const LAUNCH_TOKEN_FILE_ENV = "AGEND_LAUNCH_TOKEN_FILE";
const TOKEN = /^[a-f0-9]{64}$/;

/** The token from the environment, else from the file it names (a regular file holding one token); removes both. */
export function takeLaunchToken(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const direct = env[LAUNCH_TOKEN_ENV], file = env[LAUNCH_TOKEN_FILE_ENV];
  delete env[LAUNCH_TOKEN_ENV];
  delete env[LAUNCH_TOKEN_FILE_ENV];
  if (direct) return direct;
  if (!file) return undefined;
  try {
    const stat = lstatSync(file);
    if (!stat.isFile() || stat.size > 256) return undefined;
    const value = readFileSync(file, "utf8").trim();
    return TOKEN.test(value) ? value : undefined;
  } catch { return undefined; }
}

/** Writes (0600, atomically) or, without a token, removes the instance's token file. */
export function writeLaunchTokenFile(path: string, token: string | undefined): void {
  if (token === undefined) { rmSync(path, { force: true }); return; }
  if (!TOKEN.test(token)) throw new Error("launch token has an unexpected shape");
  atomicWriteFileSync(path, token + "\n", { mode: 0o600 });
}
