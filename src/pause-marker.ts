import { existsSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { ensureInstanceDir } from "./private-dir.js";
import { join } from "node:path";

export const PAUSED_MARKER_FILE = "paused";
const LEGACY_PAUSED_MARKER_FILE = "paused-state.json";
/**
 * Why the instance is paused, beside the marker rather than inside it: the
 * marker's single-number format is what older versions read back, so a
 * rollback keeps working. Absent means "unknown" (written before this file).
 */
export const PAUSE_REASON_FILE = "paused-reason";
/** `error`: a non-auth error pause (e.g. model capacity exhausted); `auth`: a login failure. */
export type PauseReason = "idle" | "warm_cap" | "operator" | "auth" | "stale_auth" | "error" | "quota" | import("./opencode2-quota.js").OpenCodeLimit;
export function isOpenCodeLimit(reason: string | null | undefined): reason is import("./opencode2-quota.js").OpenCodeLimit {
  return reason === "opencode2_ultra" || reason === "opencode2_rate";
}
export function isQuotaPause(reason: string | null | undefined): boolean {
  return reason === "quota" || isOpenCodeLimit(reason);
}
export type WakeReason = "message" | "schedule" | "operator" | "coordinator" | "sign_in";
const PAUSE_REASONS: readonly PauseReason[] = ["idle", "warm_cap", "operator", "auth", "stale_auth", "error", "quota", "opencode2_ultra", "opencode2_rate"];

export function hasPausedMarker(instanceDir: string): boolean {
  return existsSync(join(instanceDir, PAUSED_MARKER_FILE))
    || existsSync(join(instanceDir, LEGACY_PAUSED_MARKER_FILE));
}

export function writePausedMarker(instanceDir: string, pausedAt = Date.now(), reason?: PauseReason | null): void {
  ensureInstanceDir(instanceDir);
  writeFileSync(join(instanceDir, PAUSED_MARKER_FILE), String(pausedAt), { encoding: "utf8", mode: 0o600 });
  if (reason) writeFileSync(join(instanceDir, PAUSE_REASON_FILE), reason, { encoding: "utf8", mode: 0o600 });
  else { try { unlinkSync(join(instanceDir, PAUSE_REASON_FILE)); } catch { /* absent */ } }
  // M-4314: the login a sign-in pause was for belongs to that pause only. A sign-in pause rewritten in place (a restore
  // after a failed start) keeps it; any other reason drops it.
  if (!isSignInPause(reason)) { try { unlinkSync(join(instanceDir, PAUSED_LOGIN_FILE)); } catch { /* absent */ } }
}

/**
 * M-4314: the login (backend + credential profile, null = the backend's default login) a sign-in pause was raised for.
 * When the agent has since been moved to another login, that pause and its Needs you item are about a login it no longer
 * uses. Beside the marker, like the reason, so the marker's format stays what older versions read.
 */
export const PAUSED_LOGIN_FILE = "paused-login";
export interface PausedLogin { readonly backend: string; readonly profile: string | null; readonly reconnect?: true }

export function isSignInPause(reason: PauseReason | null | undefined): reason is "auth" | "stale_auth" {
  return reason === "auth" || reason === "stale_auth";
}

export function writePausedLogin(instanceDir: string, login: PausedLogin): void {
  ensureInstanceDir(instanceDir);
  writeFileSync(join(instanceDir, PAUSED_LOGIN_FILE), JSON.stringify({ backend: login.backend, profile: login.profile ?? null, ...(login.reconnect ? { reconnect: true } : {}) }), { encoding: "utf8", mode: 0o600 });
}

export function readPausedLogin(instanceDir: string): PausedLogin | null {
  try {
    const value = JSON.parse(readFileSync(join(instanceDir, PAUSED_LOGIN_FILE), "utf8")) as { backend?: unknown; profile?: unknown; reconnect?: unknown };
    if (typeof value?.backend !== "string" || !value.backend) return null;
    if (value.profile !== null && typeof value.profile !== "string") return null;
    return { backend: value.backend, profile: value.profile || null, ...(value.reconnect === true ? { reconnect: true } : {}) };
  } catch {
    return null;
  }
}

export function readPauseReason(instanceDir: string): PauseReason | null {
  try {
    const value = readFileSync(join(instanceDir, PAUSE_REASON_FILE), "utf8").trim();
    return (PAUSE_REASONS as readonly string[]).includes(value) ? value as PauseReason : null;
  } catch {
    return null;
  }
}

export function clearPausedMarker(instanceDir: string): void {
  for (const file of [PAUSED_MARKER_FILE, LEGACY_PAUSED_MARKER_FILE, PAUSE_REASON_FILE, PAUSED_LOGIN_FILE]) {
    try { unlinkSync(join(instanceDir, file)); } catch { /* absent marker */ }
  }
}

export function readPausedAt(instanceDir: string): number | null {
  try {
    const value = Number(readFileSync(join(instanceDir, PAUSED_MARKER_FILE), "utf8").trim());
    if (Number.isFinite(value) && value > 0) return value;
  } catch { /* try legacy format */ }
  try {
    const legacy = JSON.parse(readFileSync(join(instanceDir, LEGACY_PAUSED_MARKER_FILE), "utf8")) as { paused_at?: unknown };
    return typeof legacy.paused_at === "number" && Number.isFinite(legacy.paused_at) ? legacy.paused_at : null;
  } catch {
    return null;
  }
}
