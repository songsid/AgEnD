/**
 * M-4238: the record of a Claude credential-profile switch AgEnD itself made for one instance, so the relaunch may answer
 * Claude Code 2.1.339's account question ("This session belongs to another account") with "Copy to <account> and
 * continue" — and only that question, for that account, shortly after that switch. Written by the fleet when it carries
 * the conversation into the new profile (FleetManager.switchConversation), read by the Claude backend's dialog entries,
 * cleared once the copy is confirmed. Anything else on that screen stays held for a person.
 *
 * `<instanceDir>/claude-account-switch.json`: { from, to, account, at }. `account` is how Claude names the new profile's
 * login on that screen, "<email> (<organization>)", from the profile's own `.claude.json` (captured on 2.1.339: the
 * "Logged in as" row and the "Copy to … and continue" option both read exactly that).
 */
import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const CLAUDE_ACCOUNT_SWITCH_FILE = "claude-account-switch.json";
/** How long after the switch its record may answer: the relaunch shows the question at once. */
export const CLAUDE_ACCOUNT_SWITCH_TTL_MS = 15 * 60_000;

export interface ClaudeAccountSwitch { from: string | null; to: string | null; account: string; at: number }

/** "<email> (<organization>)" for the login in a Claude config dir's `.claude.json`; null when either is missing. */
export function claudeAccountDisplay(claudeJsonPath: string): string | null {
  try {
    const account = (JSON.parse(readFileSync(claudeJsonPath, "utf8")) as { oauthAccount?: { emailAddress?: unknown; organizationName?: unknown } }).oauthAccount;
    const email = typeof account?.emailAddress === "string" ? account.emailAddress.trim() : "";
    const org = typeof account?.organizationName === "string" ? account.organizationName.trim() : "";
    return email && org && !/[\r\n]/.test(email + org) ? `${email} (${org})` : null;
  } catch {
    return null;
  }
}

export function writeClaudeAccountSwitch(instanceDir: string, record: Omit<ClaudeAccountSwitch, "at">, now = Date.now()): void {
  const path = join(instanceDir, CLAUDE_ACCOUNT_SWITCH_FILE), tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify({ ...record, at: now }), { mode: 0o600 });
  renameSync(tmp, path);
}

export function clearClaudeAccountSwitch(instanceDir: string): void {
  try { rmSync(join(instanceDir, CLAUDE_ACCOUNT_SWITCH_FILE), { force: true }); } catch { /* best effort */ }
}

/** The record, while it may still answer (written at most CLAUDE_ACCOUNT_SWITCH_TTL_MS ago); null otherwise. */
export function readClaudeAccountSwitch(instanceDir: string | null | undefined, now = Date.now()): ClaudeAccountSwitch | null {
  if (!instanceDir) return null;
  try {
    const r = JSON.parse(readFileSync(join(instanceDir, CLAUDE_ACCOUNT_SWITCH_FILE), "utf8")) as Partial<ClaudeAccountSwitch>;
    if (typeof r.account !== "string" || !r.account || typeof r.at !== "number" || !Number.isFinite(r.at)) return null;
    const age = now - r.at;
    if (age < 0 || age > CLAUDE_ACCOUNT_SWITCH_TTL_MS) return null;
    return { from: typeof r.from === "string" ? r.from : null, to: typeof r.to === "string" ? r.to : null, account: r.account, at: r.at };
  } catch {
    return null;
  }
}
