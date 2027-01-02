import { isAgendOpening } from "../session-openings.js";
import { claudeAbsorbedText } from "../transcript-needles.js";
import type { ComposerFaint } from "../ansi-faint.js";
import { displayWidth } from "../ls-rows.js";
import { prepareManagedClaudeLaunch, type ManagedClaudeLaunch, type ManagedClaudeBinding, type ManagedClaudeRuntime } from "../claude-credential-launch.js";
import { CLAUDE_DANGEROUS_COMMAND_BLOCKED_NOTICE, writeClaudeDangerGuard } from "./claude-danger-guard.js";
export { CLAUDE_DANGEROUS_COMMAND_BLOCKED_NOTICE };
import { claudeUsageCreditsPrompt } from "./claude-usage-credits.js";
import { staticBackendVersion } from "../backend-version-static.js";
import { CLAUDE_MESSAGE_MARK, CLAUDE_MINIMUM_ERROR } from "../claude-model-minimum.js";
import { EFFORT_CAPABILITIES, parseClaudeEffortCapability } from "./effort-metadata.js";
import { SELECTION_REQUEST_MAX, SHELL_TITLE, selectionCard } from "../selection-card.js";
import { claudeFilePermission } from "./claude-file-permission.js";
import { cliHelp, flagEffort, helpOption } from "./launch-effort.js";
import { classicGuardStatus, classicOwnerMcpServers, classicPlanDigest, stageClaudeClassicGuard, type ClassicGuardLaunch, type ClassicRestrictedPlan } from "../classic-cli-guard.js";
import type { ContactGuardStatus } from "../contact-auth-types.js";
import { basename, dirname, join, resolve } from "node:path";
import { chmodSync, closeSync, constants as fsConstants, existsSync, fstatSync, lstatSync, openSync, readSync, mkdirSync, readFileSync, readdirSync, readlinkSync, realpathSync, renameSync, rmdirSync, statSync, symlinkSync, unlinkSync, writeFileSync, writeSync } from "node:fs";
import { isClaudeMainRecord } from "../claude-model-observation.js";
import { connectorsOnlyStatus, type ConnectorsOnlyStatus } from "../agend-connectors-only.js";
import { homedir } from "node:os";
import { createHash, randomUUID } from "node:crypto";
import { credentialHomeSpec, credentialProfileHome, prepareCredentialProfileHome, resolveCredentialProfile } from "./credential-profile.js";
import { getAgendHome } from "../paths.js";
import { claudeForkedFrom, copyOfLaunched, readStatusLine } from "../claude-conversation.js";
import { t } from "../locale.js";
import { clearClaudeAccountSwitch, readClaudeAccountSwitch } from "./claude-account-switch.js";
import { selectedGeneralHostSession } from "../general-binding.js";
import { ResumeBlockedError, UnsupportedCliError } from "./types.js";
import { claudeOneMillionOffered } from "./claude-context.js";
import { type CliBackend, type CliBackendConfig, type ErrorPattern, type InputBox, type RemoteCardOption, type RemoteQuestionCard, type RuntimeDialog, type StartupDialog, CLI_PROBE_LONGEST_LEAF_MS, promptCacheTtl, resolveBinary, shellQuote, validateModel, warnIfModelMismatch } from "./types.js";

/** Mirror Claude Code's ~/.claude/projects key for a working directory. Exported for the detection-signal seam. */
export function claudeProjectKey(cwd: string): string {
  let canonical = resolve(cwd);
  try { canonical = realpathSync(canonical); } catch { /* Claude also falls back to the unresolved absolute path */ }

  // Claude Code replaces every non-ASCII alphanumeric character, not only
  // separators. A slash-only replacement misses dots (notably ~/.agend),
  // underscores and spaces, falsely making an existing transcript look absent.
  const sanitized = canonical.replace(/[^a-zA-Z0-9]/g, "-");
  if (sanitized.length <= 200) return sanitized;

  // Claude bounds long project keys to a 200-character prefix plus its stable
  // Java-style string hash. Keep this rare case aligned as well.
  let hash = 0;
  for (let i = 0; i < canonical.length; i++) {
    hash = ((hash << 5) - hash + canonical.charCodeAt(i)) | 0;
  }
  return `${sanitized.slice(0, 200)}-${Math.abs(hash).toString(36)}`;
}

/**
 * #1754: the directory Claude Code keys a project's auto-memory by — the repository's own root, which for a git
 * worktree is the main checkout's (its memory sits under `projects/<that root's key>/memory/`, shared by every worktree),
 * and for a directory outside any repository the directory itself. Read from the files git leaves (`.git` as a folder,
 * or a worktree's `.git` file → its `commondir`), never by running git: this runs at an instance's launch.
 */
/**
 * M-3522 review: git's small pointer files (`.git` as a file, a worktree's `commondir`) are read only when they are
 * regular files of at most 4 KiB, opened non-blocking and checked on the open descriptor — a FIFO, a device or a huge
 * file in their place is refused (as an unusual layout), never waited on. The Details page calls this on a request.
 */
const GIT_POINTER_MAX_BYTES = 4096;
function readGitPointer(path: string): string {
  const fd = openSync(path, fsConstants.O_RDONLY | (fsConstants.O_NONBLOCK ?? 0));
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || st.size > GIT_POINTER_MAX_BYTES) throw new Error("not a small regular file");
    const buf = Buffer.alloc(st.size);
    const n = readSync(fd, buf, 0, st.size, 0);
    return buf.subarray(0, n).toString("utf-8");
  } finally { closeSync(fd); }
}

export function claudeMemoryRoot(cwd: string): string {
  let dir = resolve(cwd);
  try { dir = realpathSync(dir); } catch { /* as given */ }
  for (let at = dir; ; at = dirname(at)) {
    const dotGit = join(at, ".git");
    let st;
    try { st = statSync(dotGit); } catch { st = null; }
    if (st?.isDirectory()) return at;
    if (st?.isFile()) {
      try {
        const gitdir = /^gitdir:\s*(.+)$/m.exec(readGitPointer(dotGit))?.[1]?.trim();
        if (gitdir) {
          const worktreeGitDir = resolve(at, gitdir);
          const common = resolve(worktreeGitDir, readGitPointer(join(worktreeGitDir, "commondir")).trim());
          if (basename(common) === ".git") return dirname(common);
        }
      } catch { /* a submodule or an unusual layout: this directory is its own root */ }
      return at;
    }
    if (dirname(at) === at) return dir;
  }
}

/**
 * #1754: a named profile is its own `projects/`, so Claude Code's auto-memory for this project would start empty there
 * and stay apart from every other instance's. Memory is knowledge, not an account — shared like the instructions,
 * agents and skills are (#1699 (a)): `<profile>/projects/<repo key>/memory` becomes a link to the shared one
 * (`<shared config>/projects/<repo key>/memory`). Transcripts beside it stay the profile's own.
 * Never replaces anything real: a non-empty memory folder in the profile is left as it is (and said so); an empty one
 * — what claude makes before it has written anything — gives way to the link. Returns what it found or did.
 */
export function linkSharedClaudeMemory(profileDir: string, workingDirectory: string, sharedConfigDir = claudeConfigDirFor(null)):
  "linked" | "already-linked" | "kept-own" | "kept-other-link" | "failed" {
  const key = claudeProjectKey(claudeMemoryRoot(workingDirectory));
  const shared = join(sharedConfigDir, "projects", key, "memory");
  const target = join(profileDir, "projects", key, "memory");
  try {
    let existing;
    try { existing = lstatSync(target); } catch { existing = null; }
    if (existing?.isSymbolicLink()) {
      if (resolve(dirname(target), readlinkSync(target)) !== resolve(shared)) return "kept-other-link";
      // Ours — but it may point at nothing yet (linked before the shared side was made, or that side since removed):
      // the shared folder must be there for a note to land. A file in its place throws (EEXIST): the failure path below.
      mkdirSync(shared, { recursive: true });
      return "already-linked";
    }
    if (existing?.isDirectory()) {
      if (readdirSync(target).length > 0) {
        console.warn(`[agend] a credential profile has its own Claude memory, so it is not linked to the shared one: ${target}`);
        return "kept-own";
      }
      rmdirSync(target);
    } else if (existing) {
      return "kept-own";
    }
    mkdirSync(shared, { recursive: true });
    mkdirSync(dirname(target), { recursive: true });
    symlinkSync(shared, target, "dir");
    return "linked";
  } catch (err) {
    console.warn(`[agend] could not link a credential profile's Claude memory to the shared one (${(err as Error).message}): ${target}`);
    return "failed";
  }
}

/**
 * #1699: the config dir of a NAMED credential profile — the one string every writer and reader of that profile uses
 * (claude names its macOS Keychain item after it). Null for no profile.
 */
export function claudeProfileConfigDir(backendOptions: Record<string, unknown> | undefined): string | null {
  let profile: string | null;
  try { profile = resolveCredentialProfile(backendOptions); } catch { return null; }
  return profile ? credentialProfileHome(getAgendHome(), "claude-code", profile) : null;
}

/**
 * Claude Code's config dir as an instance's CLI sees it: its profile's (#1699), else exactly as before —
 * `CLAUDE_CONFIG_DIR` from the fleet's own environment, or `~/.claude`.
 */
export function claudeConfigDirFor(profileDir: string | null | undefined): string {
  return profileDir || process.env.CLAUDE_CONFIG_DIR?.trim() || join(homedir(), ".claude");
}

/**
 * M-4112: the permission mode an agent that asks before acting starts in. A person's own Claude settings may choose a
 * manual-family mode for it: `default` (or its 2.1.333+ alias `manual`), `acceptEdits` or `plan`. Anything else (no
 * defaultMode, `auto`, `dontAsk`, `bypassPermissions`, a value this table does not know) starts in `default`, so Auto
 * mode's classifier never decides instead of a person (M-4111).
 *
 * Read as Claude Code 2.1.335 reads them, highest first, and the first file that sets `permissions.defaultMode` decides:
 * `<cwd>/.claude/settings.local.json`, `<cwd>/.claude/settings.json` (the working directory only: a parent folder's
 * is not read), then the config dir's `settings.json`. Managed policy is not read: the launch then keeps `default`.
 * A file that is missing, too large or not JSON sets nothing.
 */
const CLAUDE_MANUAL_FAMILY_MODES: ReadonlyMap<string, string> = new Map([["default", "default"], ["manual", "default"], ["acceptEdits", "acceptEdits"], ["plan", "plan"]]);
export function claudeLaunchPermissionMode(configDir: string, workingDirectory: string): string {
  for (const file of [join(workingDirectory, ".claude", "settings.local.json"), join(workingDirectory, ".claude", "settings.json"), join(configDir, "settings.json")]) {
    let mode: unknown;
    try {
      if (statSync(file).size > 1_048_576) continue;
      const parsed = JSON.parse(readFileSync(file, "utf8")) as { permissions?: { defaultMode?: unknown } } | null;
      mode = parsed && typeof parsed === "object" && parsed.permissions && typeof parsed.permissions === "object" ? parsed.permissions.defaultMode : undefined;
    } catch { continue; }
    if (mode === undefined) continue;
    return (typeof mode === "string" && CLAUDE_MANUAL_FAMILY_MODES.get(mode)) || "default";
  }
  return "default";
}

/**
 * #1699: the macOS Keychain item holding the login of claude run with `CLAUDE_CONFIG_DIR=<configDir>` — claude
 * 2.1.296's own naming: the exact string it was given, NFC-normalised, hashed (sha256, first 8 hex digits). So the dir
 * must be spelled exactly as at launch (credentialProfileHome: absolute, no trailing slash). Only a named profile has
 * one: the shared login, with the variable unset, is the unsuffixed "Claude Code-credentials".
 */
export function claudeKeychainService(configDir: string): string {
  return `Claude Code-credentials-${createHash("sha256").update(configDir.normalize("NFC")).digest("hex").slice(0, 8)}`;
}

/** S-341: where Claude Code reads an enterprise managed-mcp.json on this platform (managed MCP docs); null elsewhere. */
export function claudeManagedMcpPath(platform: NodeJS.Platform = process.platform): string | null {
  if (platform === "darwin") return "/Library/Application Support/ClaudeCode/managed-mcp.json";
  if (platform === "linux") return "/etc/claude-code/managed-mcp.json";
  if (platform === "win32") return "C:\\Program Files\\ClaudeCode\\managed-mcp.json";
  return null;
}

/**
 * S-341: the names of the person's own Claude Code MCP servers this agent would load without the switch: user scope
 * and this project's local scope in `.claude.json`, and the workspace `.mcp.json`. Names only; best effort (plugins and
 * claude.ai connectors are not listed here, and are left out the same way).
 */
export function claudeOwnMcpServerNames(claudeJson: string, cwd: string): string[] {
  const keys = (v: unknown) => (v && typeof v === "object" && !Array.isArray(v) ? Object.keys(v as Record<string, unknown>) : []);
  const out = new Set<string>();
  try {
    const root = JSON.parse(readFileSync(claudeJson, "utf8")) as Record<string, unknown>;
    for (const name of keys(root.mcpServers)) out.add(name);
    const projects = root.projects as Record<string, { mcpServers?: unknown }> | undefined;
    if (projects && typeof projects === "object" && Object.hasOwn(projects, cwd)) for (const name of keys(projects[cwd]?.mcpServers)) out.add(name);
  } catch { /* none readable */ }
  try { for (const name of keys((JSON.parse(readFileSync(join(cwd, ".mcp.json"), "utf8")) as Record<string, unknown>).mcpServers)) out.add(name); }
  catch { /* none */ }
  for (const name of [...out]) if (name === "agend" || name.startsWith("agend-")) out.delete(name);
  return [...out].sort();
}

/** Claude Code's top-level config file: `<profile dir>/.claude.json` for a profile, else honoring CLAUDE_CONFIG_DIR. */
export function claudeJsonPath(profileDir?: string | null): string {
  const configDir = profileDir || process.env.CLAUDE_CONFIG_DIR?.trim();
  return configDir ? join(configDir, ".claude.json") : join(homedir(), ".claude.json");
}

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * Take `lockPath` via exclusive create, recording {pid, token} so a stale lock
 * can be attributed. Returns the token to release with, or null when the lock
 * could not be acquired within the retry budget.
 *
 * A held lock is NEVER auto-reclaimed. Reclaiming under concurrency cannot be
 * made atomic with the primitives available (rename/link both leave a window
 * where a reclaimed-and-reacquired live lock gets stolen), and every claude.json
 * update is best-effort with a fallback — a skipped trust write is picked up by
 * the startup-dialog dismisser. A lock left by a crashed holder therefore means
 * skipped updates until it is removed manually (delete the .agend.lock file);
 * the crash window is one writeFileSync inside a ~1ms critical section. When
 * the recorded owner PID is verifiably dead we skip immediately instead of
 * burning the whole retry budget waiting for a release that can never come.
 */
export function acquireClaudeJsonLock(lockPath: string, maxAttempts = 40): string | null {
  const token = `${process.pid}.${Math.random().toString(16).slice(2)}`;
  const payload = JSON.stringify({ pid: process.pid, token });
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      writeFileSync(lockPath, payload, { flag: "wx", mode: 0o600 });
      return token;
    } catch { /* already held — fall through to the holder check */ }

    let ownerPid: number | null = null;
    try {
      ownerPid = Number((JSON.parse(readFileSync(lockPath, "utf-8")) as { pid?: unknown }).pid) || null;
    } catch { continue; /* vanished (retry the create now) or content not written yet (retry) */ }
    if (ownerPid !== null) {
      try {
        process.kill(ownerPid, 0);
      } catch (err) {
        // ESRCH = the holder is dead and will never release — give up now.
        // EPERM means alive under another user: keep waiting like any holder.
        if ((err as NodeJS.ErrnoException).code === "ESRCH") return null;
      }
    }
    sleepSync(25);
  }
  return null;
}

/** Release a lock taken by acquireClaudeJsonLock, only if we still own it. */
export function releaseClaudeJsonLock(lockPath: string, token: string): void {
  try {
    const holder = JSON.parse(readFileSync(lockPath, "utf-8")) as { token?: unknown };
    if (holder.token === token) unlinkSync(lockPath);
  } catch { /* already gone or replaced — nothing of ours to release */ }
}

/**
 * Read-modify-write claude.json under a lock file, so concurrent instance
 * spawns don't drop each other's updates, then replace it via atomic rename so
 * a reader never sees a torn file. The file and its lock are created 0600 —
 * claude.json holds OAuth account data, and the rename would otherwise replace
 * the CLI's own 0600 file with the temp file's default 0644/umask mode.
 * `mutate` returns false to skip the write. If the lock cannot be acquired the
 * update is SKIPPED, never performed unlocked (last-write-wins against a
 * concurrent holder could drop that holder's entry); an existing-but-
 * unparseable file is likewise left untouched — never clobber the user's whole
 * config over a parse error. Both give up to the getStartupDialogs() fallback.
 */
export function updateClaudeJson(mutate: (cfg: Record<string, unknown>) => boolean, profileDir?: string | null): void {
  const path = claudeJsonPath(profileDir);
  // The parent must exist before both the lock create and the rename — on a
  // fresh machine (no ~/.claude.json yet) an ENOENT here previously made every
  // lock attempt fail, silently degrading to unlocked last-write-wins.
  mkdirSync(dirname(path), { recursive: true });
  const lockPath = `${path}.agend.lock`;
  const token = acquireClaudeJsonLock(lockPath);
  if (token === null) return;
  try {
    let cfg: Record<string, unknown> = {};
    let raw: string | null = null;
    try { raw = readFileSync(path, "utf-8"); } catch (err) {
      // Only a missing file starts empty. Any other read error (permission, I/O) leaves the file untouched (M-3749 review):
      // writing a fresh document would replace the user's whole config.
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") return;
    }
    if (raw !== null) {
      try {
        const parsed: unknown = JSON.parse(raw);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return;
        cfg = parsed as Record<string, unknown>;
      } catch { return; }
    }
    if (!mutate(cfg)) return;
    const tempPath = join(dirname(path), `.claude.json.${process.pid}.${Math.random().toString(16).slice(2)}.tmp`);
    try {
      writeFileSync(tempPath, JSON.stringify(cfg, null, 2), { flag: "wx", mode: 0o600 });
      chmodSync(tempPath, 0o600); // mode above is masked by umask; make 0600 unconditional
      renameSync(tempPath, path);
    } finally {
      try { unlinkSync(tempPath); } catch { /* already renamed */ }
    }
  } finally {
    releaseClaudeJsonLock(lockPath, token);
  }
}


/**
 * Claude's session-resume prompt with the cursor on the destructive default.
 * 2.1.261 painted two options; 2.1.286 paints three (captured live, see
 * tests/fixtures/claude-2.1.286-resume-three-options.pane.txt):
 *
 *   ❯ 1. Resume from summary (recommended)      ← "(instant, recommended)" when
 *     2. Resume full session as-is                 a summary is already computed
 *     3. Don't ask me again
 *
 * Anchored to the selector + option number so transcript prose quoting the
 * sentence never matches.
 */
export const CLAUDE_RESUME_PROMPT_DEFAULT = /^[ \t]*[❯›][ \t]*1\.[ \t]*Resume from summary \((?:instant, )?recommended\)/m;
/**
 * The resume prompt's two-option menu in ANY arrangement: two consecutive
 * numbered "Resume …" rows. Matches the default shape too, so it must be
 * ordered AFTER the exact entry; on its own it means "a resume menu we do not
 * know how to navigate" — hold, never press.
 */
export const CLAUDE_RESUME_PROMPT_MENU = /^[ \t]*[❯›]?[ \t]*\d\.[ \t]*Resume (?:full session as-is|from summary)[^\n]*\n[ \t]*[❯›]?[ \t]*\d\.[ \t]*Resume (?:full session as-is|from summary)/m;

const RESUME_OPTION_ROW = /^[ \t]*[❯›]?[ \t]*\d\.[ \t]*Resume (?:full session as-is|from summary)/;
/** 2.1.286 appends a persistent "never ask" option after the two Resume rows ("Don't ask me again"; 2.1.326: "Don't ask again"). */
const RESUME_NEVER_ASK_ROW = /^[ \t]*[❯›]?[ \t]*\d\.[ \t]*Don't ask (?:me )?again[ \t]*$/;
const RESUME_DIALOG_FOOTER = /Enter to confirm|Esc to cancel|↑↓|to select|to navigate/i;
/** Any third numbered option under the pair (a wording AgEnD does not know yet). */
const RESUME_OTHER_OPTION_ROW = /^[ \t]*[❯›]?[ \t]*3\.[ \t]*\S/;

/**
 * Is the resume menu the CURRENT interactive region of the pane, and is the
 * cursor on the destructive default? Bottom-anchored on purpose: the LAST pair
 * of option rows must be followed only by the dialog's own footer (at most two
 * rows) — a quoted capture of the menu in a transcript is followed by more
 * transcript and, above all, by the real `❯` input row, so it is not active.
 */
export function claudeResumeMenuState(pane: string): { active: boolean; defaultCursor: boolean } {
  const rows = pane.replace(/\r/g, "").split("\n");
  let start = -1;
  for (let i = rows.length - 2; i >= 0; i--) {
    if (RESUME_OPTION_ROW.test(rows[i]) && RESUME_OPTION_ROW.test(rows[i + 1])) { start = i; break; }
  }
  if (start < 0) return { active: false, defaultCursor: false };
  const trailing = rows.slice(start + 2).filter(r => r.trim().length > 0);
  // The third option belongs to the menu, not to whatever follows it: skip it
  // (once, directly under the pair) before judging what trails the menu.
  // 2.1.326 reworded it ("Don't ask again"), and the menu then read as no menu at all — neither answered nor held. Any
  // other numbered row in that place is still the menu's (fail-safe): active, so the hold entry holds it, but never the
  // known default, so nothing presses a key on a menu whose rows are not all known.
  let unknownRow = false;
  if (trailing.length > 0 && RESUME_NEVER_ASK_ROW.test(trailing[0])) trailing.shift();
  else if (trailing.length > 0 && RESUME_OTHER_OPTION_ROW.test(trailing[0])) { trailing.shift(); unknownRow = true; }
  const active = trailing.length <= 2 && trailing.every(r => RESUME_DIALOG_FOOTER.test(r));
  const defaultCursor = !unknownRow && /^[ \t]*[❯›][ \t]*1\.[ \t]*Resume from summary \((?:instant, )?recommended\)/.test(rows[start]);
  return { active, defaultCursor };
}
const resumeDefaultActive = (pane: string): boolean => { const s = claudeResumeMenuState(pane); return s.active && s.defaultCursor; };
const resumeMenuActive = (pane: string): boolean => claudeResumeMenuState(pane).active;

/**
 * 2.1.295's cold-cache resume prompt (`O4e` in the binary; not live-captured — server-gated, so its rows below are
 * from the binary's strings and component):
 *
 *   Resume this conversation?
 *   This conversation has been inactive for 3h 12m and is 412.3k tokens long. Resuming it will use about 38% of your
 *   5-hour usage limit.
 *   [Your unsent message will still be there after you answer.]        (idle trigger, a draft in the composer)
 *   ❯ 1. Resume                                                         (the idle trigger hides the numbers)
 *     2. Start a new conversation
 *        Claude can look this one up if you refer to it later
 *   Enter to confirm · Esc to resume
 *
 * It opens on resume at launch, and — by a timer — while the instance sits idle once its prompt cache has gone cold
 * (never at submit). Gated by server flags (`tengu_amber_tally` credit config; the idle watcher `tengu_drifting_nova`),
 * a subscription tier, a cold cache (or another model) and a cost of at least 5% of the 5-hour limit. While it is
 * up, typed or pasted text goes to the composer's draft and Enter is refused until an arrow is pressed; "Start a new
 * conversation" runs /clear, and a server flag can put the cursor there.
 *
 * AgEnD keeps the context, like the old resume menu: it answers Escape, which the dialog itself labels "resume" and
 * which needs no cursor — never Enter, never an arrow. Only this exact shape is answered: the title row, the
 * inactivity sentence, exactly the known options with their exact descriptions (coldResumeOptionsExact) and the footer,
 * bottom-anchored. Any other screen carrying the title is held for a human.
 *
 * The rows drawn above (description under its option) are how the binary-derived fixtures of 2.1.295/2.1.304 assumed
 * it; the live captures of 2026-11-07 show the description beside the label (see coldResumeOptionsExact), which those
 * versions' predicate held for a human whenever the server offered the look-up.
 *
 * 2.1.304 (binary `yrt`; the changelog's "warning before resuming an inactive conversation on Pro and Max"): the idle
 * trigger labels the same key "Esc to dismiss" — the action behind it is unchanged (`onCancel` → "dismiss" in both
 * versions: the prompt goes, the conversation stays) — and the description row under "Start a new conversation" is
 * shown only when the server offers the look-up. Both are this shape.
 *
 * M-4644: 2.1.348 also carries a second cold-cache prompt, "Continue this conversation?" (body "…so to continue, Claude has
 * to re-read all N tokens. That will use …", an option "Compact, then continue"), behind a server gate the offline rig
 * could not reach (not `tengu_quilted_fern`, which still shows "Resume this conversation?"). Never seen live, so its keys
 * are not known: its title is read here only so that the prompt is held for a person (titled, never exact), not typed into.
 */
const COLD_RESUME_TITLE = /^[ \t]*(Resume this conversation|Continue this conversation)\?[ \t]*$/;
const COLD_RESUME_RESUME_ROW = /^[ \t]*(?:[❯›][ \t]*)?(?:1\.[ \t]*)?Resume[ \t]*$/;
/**
 * The input guide's parts, joined by " · " (the idle trigger adds the arrow hint when a draft is waiting). Escape's
 * label is "resume", or "dismiss" on 2.1.304's idle trigger — one of them, exactly once.
 */
const COLD_RESUME_ESC_PARTS = new Set(["Esc to resume", "Esc to dismiss"]);
const COLD_RESUME_FOOTER_PARTS = new Set(["Enter to confirm", ...COLD_RESUME_ESC_PARTS, "↑/↓ pick a row first", "↑↓ pick a row first"]);
/**
 * M-4359: 2.1.341 writes the key of a dialog hint in lower case ("enter to confirm · esc to cancel"). A hint part reads
 * the same in either case: only its leading key word is folded, never the action after it.
 */
export const claudeHintKeyCase = (part: string): string => part.replace(/^(enter|esc|escape|tab) to /, (_m, key: string) => `${key[0]!.toUpperCase()}${key.slice(1)} to `);
function coldResumeFooter(row: string): boolean {
  const parts = row.trim().split(" · ").map(claudeHintKeyCase);
  return new Set(parts).size === parts.length && parts.every(part => COLD_RESUME_FOOTER_PARTS.has(part))
    && parts.includes("Enter to confirm") && parts.filter(part => COLD_RESUME_ESC_PARTS.has(part)).length === 1;
}
/** The body, joined across its wrapped rows: exactly the inactivity sentence, and the draft line when one is waiting. */
const COLD_RESUME_BODY = /^This conversation has been inactive for [^.]+? and is \S+ tokens long\. Resuming it will use (?:all|about \d+%) of your 5-hour usage limit\.(?: Your unsent message will still be there after you answer\.)?$/;

export function claudeColdResumePromptState(pane: string): { titled: boolean; exact: boolean } {
  const rows = claudeRows(pane);
  let title = -1;
  for (let i = rows.length - 1; i >= 0; i--) {
    if (COLD_RESUME_TITLE.test(rows[i]!)) { title = i; break; }
  }
  if (title < 0) return { titled: false, exact: false };
  const below = rows.slice(title + 1);
  // A title quoted in the transcript has the live input box under it — read by the same bottom-anchored reader the
  // deliveries use (its `❯`+U+00A0 prompt row, at most CLAUDE_BOX_FOOTER_MAX_ROWS rows under the box): neither answered
  // nor held. Anything else carrying the title is the dialog (or an unknown one), however long — never read as clear.
  if (readClaudeInputBox(below.join("\n")) !== null) return { titled: false, exact: false };
  const region = below.filter(r => r.trim() !== "");
  // The whole region is parsed; any row the grammar does not name makes it not exact (held).
  let k = 0;
  const body: string[] = [];
  while (k < region.length && !COLD_RESUME_RESUME_ROW.test(region[k]!)) body.push(region[k++]!.trim());
  const bodyOk = COLD_RESUME_BODY.test(body.join(" "));
  // Options run from the "Resume" row to the footer, which must be the region's last row.
  const footerOk = region.length - k >= 3 && coldResumeFooter(region[region.length - 1]!);
  const optionsOk = footerOk && coldResumeOptionsExact(region.slice(k, region.length - 1));
  const resumeTitle = COLD_RESUME_TITLE.exec(rows[title]!)![1] === "Resume this conversation";
  return { titled: true, exact: resumeTitle && bodyOk && optionsOk && footerOk };
}

/**
 * The option rows, live-captured on 2.1.318 and 2.1.319 (2026-11-07, first live capture): a description is painted in a
 * column to the right of its label on the SAME row, after two or more spaces, and wraps inside that column onto rows of
 * its own (`claude-2.1.31[89]-cold-resume-live-*` fixtures, 80 and 160 columns). 2.1.319 adds a third option behind the server
 * flag `tengu_eager_brooks`, on the launch trigger only: "Resume from summary" (compacts, then continues). Escape keeps
 * its meaning (`onCancel` → "dismiss": the prompt goes, the full conversation stays — checked live at 0/0.3/1.5 s).
 * 2.1.331 drops that third option (M-3652): the prompt always has two, and under the same flag a cold `--continue` now
 * compacts on its own before any prompt shows (only `idleCompaction: false` or auto-compact off keeps the dialog). The
 * three-option grammar stays for hosts still on 2.1.319–2.1.330.
 */
const COLD_RESUME_OPTION_ROW = /^[ \t]*(?:[❯›][ \t]*)?(?:([1-3])\.[ \t]*)?(Resume from summary|Start a new conversation|Resume)(?:[ \t]{2,}(\S.*?))?[ \t]*$/;
const COLD_RESUME_LOOKUP_DESCRIPTION = "Claude can look this one up if you refer to it later";
const COLD_RESUME_SUMMARY_DESCRIPTION = "Claude writes a summary now, and you continue from it";

/**
 * Exactly these options, in this order: Resume (no description); Start a new conversation (none, or the look-up text);
 * and, optionally, Resume from summary (its own text). Numbers are absent (the idle trigger hides them) or 1, 2, 3.
 * A row that starts no option continues the description above it; any text the grammar does not name makes it inexact.
 */
function coldResumeOptionsExact(rows: readonly string[]): boolean {
  const options: { index?: string; label: string; description: string[] }[] = [];
  for (const row of rows) {
    const m = COLD_RESUME_OPTION_ROW.exec(row);
    if (m) { options.push({ index: m[1], label: m[2]!, description: m[3] ? [m[3]] : [] }); continue; }
    const last = options[options.length - 1];
    if (!last) return false;
    last.description.push(row.trim());
  }
  const labels = ["Resume", "Start a new conversation", "Resume from summary"].slice(0, options.length);
  if (options.length < 2 || options.some((o, i) => o.label !== labels[i])) return false;
  const numbered = options.map(o => o.index);
  if (!numbered.every(n => n === undefined) && !numbered.every((n, i) => n === String(i + 1))) return false;
  const text = options.map(o => o.description.join(" "));
  return text[0] === "" && (text[1] === "" || text[1] === COLD_RESUME_LOOKUP_DESCRIPTION)
    && (options.length === 2 || text[2] === COLD_RESUME_SUMMARY_DESCRIPTION);
}
const coldResumeExact = (pane: string): boolean => claudeColdResumePromptState(pane).exact;
const coldResumeUnknown = (pane: string): boolean => { const s = claudeColdResumePromptState(pane); return s.titled && !s.exact; };

const COLD_RESUME_TITLE_ANY = /^[ \t]*(?:Resume this conversation|Continue this conversation)\?[ \t]*$/m;
const COLD_RESUME_DESCRIPTION = "Claude cold-cache resume prompt — Escape (its own 'resume', or 'dismiss' on 2.1.304's idle trigger): keep the full context";
/**
 * 2.1.322 audit: with the server's summary option and new-conversation focus, the prompt paints before it takes keys,
 * and an Escape sent on first sight was dropped (live: 5 of 6 launches on 2.1.322, 1 of 6 on 2.1.319). Escape here
 * only ever means the prompt's own "resume" or "dismiss" — both keep the conversation — so a dropped one is sent again:
 * three sends at most, each only when the same exact prompt is still up a second after the last.
 */
const COLD_RESUME_RETRY = { max: 3, afterMs: 1_000 } as const;
const COLD_RESUME_HOLD_DESCRIPTION = "Claude cold-cache resume prompt (unrecognised shape) — holding for a human, never 'Start a new conversation'";


// ── First-run / trust / bypass screens (captured live from Claude Code 2.1.286) ──
//
// Fixtures: tests/fixtures/claude-2.1.286-*.pane.txt. Every predicate below is
// BOTTOM-ANCHORED on purpose, like claudeResumeMenuState: the runtime scanner
// sends keys whenever a dialog's `isActive` holds, so a transcript that quotes
// one of these screens (this very bug being discussed, a pasted capture) must
// never count — a quote is followed by more transcript and the real `❯` input
// row, a live dialog is the last thing on the screen.

/** Pane rows without carriage returns and without the blank rows tmux pads below the TUI. */
function claudeRows(pane: string): string[] {
  const rows = pane.replace(/\r/g, "").split("\n");
  while (rows.length > 0 && rows[rows.length - 1].trim() === "") rows.pop();
  return rows;
}

/** A rule of Claude's input-box frame: a row of nothing but `─`. */
const CLAUDE_BOX_RULE = /^─{10,}$/;
/**
 * M-4346: the frame's upper rule, which carries the session's title once it has one (`/rename`, kept across a restart),
 * right-aligned: `────…──── my-title ─` (2.1.341, tests/fixtures/claude-2.1.341-titled-box.pane.txt). The lower rule stays
 * bare (CLAUDE_BOX_RULE): the box is still found from the bottom up, so a quoted or dialog rule with words in it never
 * starts one. M-4442: a long title is cut to fit, leaving only `────── ` before it (2.1.346, a branched session's
 * first-message title ending `(Branch 2)`: 6 dashes on a 120-column pane), so a titled rule needs 4; a bare one still 10.
 * M-4513: a title too wide for the row is cut with `…` and keeps no dash before it at all — ` <title>… ─` from column 0
 * (2.1.346, a 120-column pane; the title held wide CJK characters). For a complete title with fewer than four dashes, see #5356 below.
 */
const CLAUDE_BOX_TOP_RULE = /^(?:─{10,}|─{4,} \S(?:.*\S)? ─+|─{0,3} \S.*… ─+)$/;
// #5356: an uncut title can also consume the entire upper rule. Require Claude's
// single separator space and a match in terminal columns with the bare lower rule.
const CLAUDE_FULL_TITLE = /^─{0,3} \S(?:.*\S)? ─$/;
function claudeBoxTop(row: string, bottom: string): boolean {
  return CLAUDE_BOX_TOP_RULE.test(row) || (CLAUDE_FULL_TITLE.test(row) && displayWidth(row) === bottom.length);
}
/** CLAUDE_BOX_TOP_RULE as pattern source, for CLAUDE_LIVE_TAIL (a live retry row above a titled box). */
const CLAUDE_BOX_TOP_RULE_SRC = "(?:─{10,}|─{4,} \\S(?:[^\\n]*\\S)? ─+|─{0,3} \\S[^\\n]*… ─+)";
/**
 * Rows Claude paints under the box: the statusLine, the permission-mode line, a hint ("paste again to expand"). More
 * than this many non-blank rows below the lower rule and that rule is not the live box's (a quoted capture, a dialog).
 */
const CLAUDE_BOX_FOOTER_MAX_ROWS = 4;
/**
 * A row of the session list Claude paints at the very bottom while background agents run (2.1.309–2.1.311, the leader's
 * recorded pane): `● main` (the session in view, filled) over one `◯ <agent>  <activity>  3m 6s · ↓ 56.8k tokens` row per
 * agent. One row per agent, so it is not bounded by CLAUDE_BOX_FOOTER_MAX_ROWS.
 */
const CLAUDE_SESSION_LIST_ROW = /^ {2}([●◯]) \S/;

/** How many rows at the bottom of `rows` are Claude's session list: two or more list rows, exactly one of them filled. */
function claudeSessionListRows(rows: readonly string[]): number {
  let n = 0, filled = 0;
  for (let i = rows.length - 1; i >= 0; i--) {
    const m = CLAUDE_SESSION_LIST_ROW.exec(rows[i]!);
    if (!m) break;
    n++;
    if (m[1] === "●") filled++;
  }
  return n >= 2 && filled === 1 ? n : 0;
}
/** Rows a box may hold before the reader stops believing it is one (Claude grows the box with the text). */
const CLAUDE_BOX_MAX_ROWS = 40;
/** The placeholder an empty box shows while messages are queued (2.1.293); it is not input. */
const CLAUDE_QUEUED_PLACEHOLDER = "Press up to edit queued messages";
/**
 * The row Claude paints at the bottom of its queue block (2.1.291, 2.1.293): `  ctrl+x ctrl+s to send now`, on a row of
 * its own — ONE row under the whole block, however many messages are queued (captured live with two).
 */
const CLAUDE_QUEUE_MARKER_ROW = /^[ \t]+(?:⎿[ \t\u00a0]+Queued · )?ctrl\+x ctrl\+s to send now[ \t]*$/;   // 2.1.326: `  ⎿  Queued · ctrl+x …`
/** The status rows Claude may paint between its queue block and the box: the spinner / retry row, then `⎿` tip rows. */
const CLAUDE_STATUS_TIP_ROW = /^ {2}⎿/;
const CLAUDE_STATUS_SPINNER_ROW = /^[^\s❯●⎿]/;
/** A paste Claude shows collapsed in the box; the pasted text itself is not on screen. */
const CLAUDE_COLLAPSED_PASTE = /\[Pasted text #\d+(?: \+\d+ lines?)?\]/g;

/**
 * Claude Code's live input box, read as a region (#1200). Captured live from 2.1.293 under the production launch
 * (tests/fixtures/claude-2.1.293-*.pane.txt):
 *
 *   ❯ draft one two three                 ← typed text: `❯` + U+00A0, then the text
 *   ──────────────────────────────────    ← the box's upper rule
 *   ❯ [Pasted text #1 +11 lines]          ← a long paste stays collapsed until it is submitted
 *   ──────────────────────────────────    ← lower rule
 *     ok                                  ← statusLine
 *     ⏵⏵ bypass permissions on (shift+tab to cycle)
 *
 * Bottom-anchored: the lower rule is the last `─` row, with at most CLAUDE_BOX_FOOTER_MAX_ROWS non-blank rows under it;
 * the upper rule is the previous `─` row. The first row inside starts with `❯` (an empty box is a bare `❯`), further
 * rows are indented two columns. Transcript echoes above the box also start with `❯` (with an ordinary space), which
 * is why the box is found by its frame and never by the glyph. Anything else — no frame near the bottom, a first row
 * that is not the prompt, a row that is not indented — is not a box this reader can vouch for: null.
 */
/**
 * #1690: claude 2.1.296's cache-warning confirmation for a runtime `/model` (and, by its binary strings, `/effort`):
 *
 *      Switch model?                                   (or: Change effort level?)
 *      Your next response will be slower and use more tokens
 *      This conversation is cached for the current model. Switching to Opus 5.5 means …
 *      ❯ 1. Yes, switch to Opus 5.5
 *        2. No, go back
 *
 * Shown only with a warm cache for another model than the last turn's. The default cursor is Yes; Escape is a clean
 * "No" (`Kept model as …`); a digit selects and confirms. `target` is what claude will switch to: a display name for a
 * name it knows (`opus` → "Opus 5.5"), the raw input for one it does not (it validates nothing). Bottom-anchored: the
 * options are the last rows apart from a short footer, so a transcript quoting the dialog is not it.
 */
export interface ClaudeSwitchDialog { kind: "model" | "effort"; target: string; cursor: 1 | 2 | null }
const SWITCH_TITLE = /^[ \t]*(Switch model\?|Change effort level\?)[ \t]*$/;
const SWITCH_YES = /^[ \t]*(❯)?[ \t]*1\.[ \t]+Yes, switch to (.+?)[ \t]*$/;
const SWITCH_NO = /^[ \t]*(❯)?[ \t]*2\.[ \t]+No, go back[ \t]*$/;
export function claudeSwitchDialog(pane: string): ClaudeSwitchDialog | null {
  const rows = pane.replace(/\r/g, "").split("\n").map(r => r.trimEnd());
  let title = -1;
  for (let i = rows.length - 1; i >= 0; i--) if (SWITCH_TITLE.test(rows[i]!)) { title = i; break; }
  if (title < 0) return null;
  let yes = -1, no = -1;
  for (let i = title + 1; i < rows.length && i <= title + 12; i++) {
    if (yes < 0 && SWITCH_YES.test(rows[i]!)) yes = i;
    else if (yes >= 0 && SWITCH_NO.test(rows[i]!)) { no = i; break; }
  }
  if (yes < 0 || no !== yes + 1) return null;
  if (rows.slice(no + 1).filter(r => r.trim() !== "").length > 3) return null;
  const y = SWITCH_YES.exec(rows[yes]!)!, n = SWITCH_NO.exec(rows[no]!)!;
  const cursor = y[1] && !n[1] ? 1 : n[1] && !y[1] ? 2 : null;
  return { kind: SWITCH_TITLE.exec(rows[title]!)![1]!.startsWith("Switch") ? "model" : "effort", target: y[2]!, cursor };
}

/**
 * #1690: does the model claude is about to switch to name the one AgEnD asked for? Display-name equality: case, a
 * `claude-` prefix, separators and the 1M marker do not count (`claude-sonnet-5-5` ≡ "Sonnet 5.5"). A bare family alias
 * matches its family's version (`opus` ≡ "Opus 5.5"); a dated id matches without its date. `default` / `opusplan` resolve to names AgEnD cannot predict:
 * any name claude resolved (not the raw input echoed back) is theirs. Anything else is a mismatch.
 */
export function claudeSwitchTargetMatches(requested: string, shown: string): boolean {
  // A dated catalog id names the same model as its display name: claude-sonnet-4-5-20250929 ≡ "Sonnet 4.5" (live, 2.1.296).
  const norm = (s: string) => s.toLowerCase().replace(/\(1m context\)|1m context|\[1m\]/g, " 1m").replace(/^claude[\s-]+/, "")
    .replace(/[-_]\d{8}(?=$|\s)/g, "").replace(/[\s._-]+/g, "");
  const want = norm(requested), got = norm(shown);
  if (!want || !got) return false;
  if (want === "default" || want === "opusplan") return shown.trim().toLowerCase() !== requested.trim().toLowerCase();
  if (want === got) return true;
  const family = /^(opus|sonnet|haiku|fable)(1m)?$/.exec(want);
  if (family) {
    const m = /^(opus|sonnet|haiku|fable)(\d+)(1m)?$/.exec(got);
    return !!m && m[1] === family[1] && (m[3] ?? "") === (family[2] ?? "");
  }
  return false;
}
const switchDialogActive = (pane: string) => claudeSwitchDialog(pane) !== null;

/**
 * M-4515: Claude Code titles a session from its first message unless it is given a name. An agent's first message is
 * AgEnD's (`[agend-human-id:…] [system:headers] …`), so that is what its box rule, the /resume picker and the terminal
 * title showed — and a branched session kept it, plus `(Branch)`. Since 2.1.76, `-n, --name <name>` sets the title
 * ("shown in the prompt box, /resume picker, and terminal title"); a session title is a `custom-title` entry in its
 * transcript.
 */
const CLAUDE_SESSION_NAME_FILE = "claude-session-name";
/**
 * At most this many terminal columns. Claude paints the title in the box's upper rule and appends ` (Branch N)` to a
 * branched session's; a title too wide for the rule is cut and loses the dashes before it (M-4513), which a reader
 * without #5274 cannot read. 60 columns plus ` (Branch 12)` keeps a full frame on any pane 80 columns wide or wider.
 * Counted on the safe side: a combining mark is 0, a character below U+0500 (Latin, Greek, Cyrillic) is 1, and every
 * other one is 2 — wide CJK and emoji such as ⭐ ✅ are 2 (Prism #5277), and a narrow script past U+0500 only gets a
 * shorter name.
 */
const CLAUDE_SESSION_NAME_COLUMNS = 60;
/** The name an agent's session gets: its display name, else its instance name; one line, at most 60 columns. */
export function claudeSessionName(config: Pick<CliBackendConfig, "instanceName" | "displayName">): string {
  const clean = (s: string | undefined) => {
    let out = "", width = 0;
    for (const ch of (s ?? "").replace(/[\x00-\x1f\x7f\u2028\u2029]+/g, " ").replace(/\s+/g, " ").trim()) {
      const w = /\p{M}/u.test(ch) ? 0 : ch.codePointAt(0)! < 0x500 ? 1 : 2;
      if (width + w > CLAUDE_SESSION_NAME_COLUMNS) break;
      out += ch; width += w;
    }
    return out.trim();
  };
  return clean(config.displayName) || clean(config.instanceName);
}
/** A title Claude Code took from one of AgEnD's own messages: it opens with one of AgEnD's markers. */
const AGEND_FIRST_MESSAGE_TITLE = /^\[(?:agend-[a-z-]+:|hid:|from:|user:|system:|STEERING\b|BTW\b|SENT AGAIN\b|App origin:)/;
/** Two conversations written within this long of each other: which is newest is not known for sure. */
const CLAUDE_NEWEST_MARGIN_MS = 2000;
/**
 * The newest conversation in a Claude project folder (what `--continue` resumes), by its id. null: none, or no clear
 * newest — another conversation was written within CLAUDE_NEWEST_MARGIN_MS of it.
 */
export function newestClaudeSession(projectDir: string): string | null {
  let best: { id: string; at: number } | null = null, second = -Infinity;
  try {
    for (const entry of readdirSync(projectDir, { withFileTypes: true })) {
      const m = /^([a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})\.jsonl$/i.exec(entry.name);
      if (!m || !entry.isFile()) continue;
      const at = statSync(join(projectDir, entry.name)).mtimeMs;
      if (!best || at > best.at) { if (best) second = best.at; best = { id: m[1]!, at }; }
      else if (at > second) second = at;
    }
  } catch { return null; }
  return best && best.at - second >= CLAUDE_NEWEST_MARGIN_MS ? best.id : null;
}
/**
 * The last entry in a transcript that `pick` takes (its value), read from the end in 1 MiB chunks. null: none.
 * "unreadable": the file could not be read, or nothing was found within 64 MiB from the end. `hint` skips lines that
 * cannot be one without parsing them.
 */
function lastTranscriptEntry<T>(transcript: string | number, hint: string, pick: (entry: Record<string, unknown>) => T | undefined): T | null | "unreadable" {
  const CHUNK = 1 << 20, LIMIT = 64 << 20;
  let fd: number;
  try { fd = typeof transcript === "number" ? transcript : openSync(transcript, "r"); } catch { return "unreadable"; }
  try {
    const size = fstatSync(fd).size;
    let end = size, carry = Buffer.alloc(0);
    while (end > 0) {
      if (size - end >= LIMIT) return "unreadable";
      const start = Math.max(0, end - CHUNK), buf = Buffer.alloc(end - start);
      readSync(fd, buf, 0, buf.length, start);
      const data = Buffer.concat([buf, carry]);
      // Whole lines only: the first piece may be cut (a UTF-8 sequence too), unless this chunk starts the file.
      const cut = start === 0 ? -1 : data.indexOf(0x0a);
      const lines = data.subarray(cut + 1).toString("utf8").split("\n");
      for (let i = lines.length - 1; i >= 0; i--) {
        const line = lines[i]!;
        if (!line.includes(hint)) continue;
        try {
          const entry = JSON.parse(line) as unknown;
          if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
          const value = pick(entry as Record<string, unknown>);
          if (value !== undefined) return value;
        } catch { /* not a whole entry */ }
      }
      carry = cut < 0 ? Buffer.alloc(0) : data.subarray(0, cut);
      end = start;
    }
    return null;
  } catch { return "unreadable"; } finally { if (typeof transcript !== "number") closeSync(fd); }
}
// A terminal rewind can remove the original error entirely. Require positive
// evidence of newer conversation activity, never just a missing error or file.
export function claudeConversationContinued(path: string, hold: { session: string; id: string; since: number }): boolean {
  return lastTranscriptEntry(path, '"message"', row => {
    if (row.uuid === hold.id) return false;
    if (row.type !== "user" && row.type !== "assistant") return;
    if (!isClaudeMainRecord({ ...row, isApiErrorMessage: false })) return;
    if (row.isApiErrorMessage || row.sessionId !== hold.session || (row.session_id && row.session_id !== hold.session)) return false;
    const msg = row.message as { role?: string; content?: unknown; stop_reason?: string } | undefined;
    if (!msg || msg.role !== row.type || msg.stop_reason === "refusal") return false;
    const content = msg.content;
    if (!(typeof content === "string" && content.length || Array.isArray(content) &&
        content.some(b => b?.type === "text" && b.text || b?.type === "image"))) return;
    return typeof row.uuid === "string" && !!row.uuid && typeof row.timestamp === "string" && Date.parse(row.timestamp) > hold.since;
  }) === true;
}

/** Complete a short append. If storage runs out, try to isolate the damaged line
 * from Claude's next record without ever truncating a concurrent writer. */
export function appendClaudeTitleRow(fd: number, row: Buffer, write = (part: Buffer) => writeSync(fd, part)): boolean {
  let offset = 0;
  try {
    while (offset < row.length) {
      const n = write(row.subarray(offset));
      if (!n) break;
      offset += n;
    }
  } catch { /* best effort below */ }
  if (offset === row.length) return true;
  if (offset) try { write(Buffer.from("\n")); } catch { /* disk still full */ }
  return false;
}

/**
 * The session's current title: the last `custom-title` entry in its transcript (the CLI writes it again as the session
 * goes on, so it is near the end); null when it has none; "unreadable" as lastTranscriptEntry.
 */
export function claudeSessionTitle(transcript: string | number): string | null | "unreadable" {
  return lastTranscriptEntry(transcript, '"custom-title"',
    e => e.type === "custom-title" && typeof e.customTitle === "string" ? e.customTitle : undefined);
}
/**
 * Whether a transcript is a conversation `--resume` can carry on: it holds a main-thread person turn (`type: "user"`,
 * not a subagent's sidechain, with a message). An empty file, or one with only metadata (a title, a mode), is not one
 * (Prism #5277).
 */
export function claudeSessionResumable(transcript: string): boolean {
  return lastTranscriptEntry(transcript, '"user"', e => e.type === "user" && e.isSidechain !== true
    && !!e.message && typeof e.message === "object" ? true : undefined) === true;
}
/**
 * M-5961: the last thing said in this conversation: an answer, or a person's own message, and when. Null: nothing was. Claude
 * 2.1.356 and 2.1.358 begin the file of a `/clear` with "user" entries for the command itself (measured), and write
 * bookkeeping with a time of its own: neither is anything said. "unreadable": its last part was read and doesn't say.
 */
/** `turn`: which one it is. Claude keeps a message's uuid in every copy, its own forks included (measured on 2.1.358). */
export function claudeLastSaid(transcript: string): { at: number | null; turn: string } | null | "unreadable" {
  return lastTranscriptEntry(transcript, '"role"', e => {
    const text = claudeSaid(e);
    if (text === undefined) return undefined;
    const at = typeof e.timestamp === "string" ? Date.parse(e.timestamp) : NaN;
    return { at: Number.isFinite(at) ? at : null, turn: typeof e.uuid === "string" ? e.uuid : JSON.stringify(e.message) };
  });
}
/** What this entry says: a prompt's own text, null for an answer or a tool's result; undefined: nothing, a command or bookkeeping. */
function claudeSaid(e: Record<string, unknown>): string | null | undefined {
  const message = e.message as { role?: unknown; content?: unknown } | undefined;
  if (e.isSidechain === true || e.isMeta === true || !message || typeof message !== "object" || e.type !== "assistant" && e.type !== "user") return undefined;
  const text = e.type === "assistant" ? null : typeof message.content === "string" ? message.content : Array.isArray(message.content) && message.content.length === 1 && (message.content[0] as { type?: unknown })?.type === "text" ? String((message.content[0] as { text?: unknown }).text) : null;
  return text !== null && CLAUDE_COMMAND_ENTRY.test(text) ? undefined : text;
}
/** A `/clear`, `/model` and the like, as Claude writes them down: "user" entries that say nothing. */
const CLAUDE_COMMAND_ENTRY = /^\s*<(?:command-name|command-message|local-command-)/;
/** Of those, the ones that only set or show something. Any other command can stand for a prompt (a skill, `/init`): that is work. */
const CLAUDE_OWN_COMMAND = /^\s*<(?:local-command-|command-name>\/(?:clear|color|config|context|cost|effort|fast|help|login|logout|mcp|model|permissions|rename|status|theme|usage)<)/;
/**
 * M-5961: whether this conversation holds nothing but AgEnD's own opening and what Claude did with it. Everything a person, another
 * agent or a schedule can have put into it says no: a prompt in any form, and a message taken into the running answer. So does a
 * file that can't be read, or is too long to be only that. Read from the start: any other conversation is told by its first prompt.
 */
export function claudeOnlyOpened(transcript: string): boolean {
  const CHUNK = 1 << 20, LIMIT = 16 << 20;
  let fd: number, opened = false;
  /** false: somebody's work. */
  const harmless = (e: Record<string, unknown>): boolean => {
    if (e.isSidechain === true || e.isMeta === true) return true;
    const absorbed = claudeAbsorbedText(e as Record<string, any>);
    if (absorbed !== null) return (e.attachment as { commandMode?: unknown } | undefined)?.commandMode === "task-notification" || /^\s*<task-notification>/.test(absorbed) || isAgendOpening(absorbed);
    if (e.type === "assistant") return opened;
    if (e.type !== "user") return true;   // bookkeeping
    const content = (e.message as { content?: unknown } | undefined)?.content, parts = typeof content === "string" ? [{ type: "text", text: content }] : Array.isArray(content) ? content as Array<{ type?: unknown; text?: unknown }> : null;
    return !!parts && parts.every(p => {
      if (p?.type === "tool_result") return opened;
      if (p?.type !== "text" || typeof p.text !== "string") return false;   // an image, a document, or a form not known here
      if (parts.length === 1 && CLAUDE_OWN_COMMAND.test(p.text)) return true;
      return isAgendOpening(p.text) && (opened = true);
    });
  };
  try { fd = openSync(transcript, "r"); } catch { return false; }
  try {
    let at = 0, rest = Buffer.alloc(0);
    for (;;) {
      const buf = Buffer.alloc(CHUNK), n = readSync(fd, buf, 0, CHUNK, at), data = Buffer.concat([rest, buf.subarray(0, n)]), cut = n === 0 ? data.length : data.lastIndexOf(0x0a) + 1;
      for (const line of data.subarray(0, cut).toString("utf8").split("\n")) {
        let e: unknown;
        try { e = JSON.parse(line); } catch { continue; }   // empty, or cut off as Claude was killed
        if (e && typeof e === "object" && !Array.isArray(e) && !harmless(e as Record<string, unknown>)) return false;
      }
      if (n === 0) return opened;
      rest = data.subarray(cut); at += n;
      if (at >= LIMIT) return false;
    }
  } catch { return false; } finally { closeSync(fd); }
}
/** The release that added `-n, --name` (2.1.75's cli.js has no such option; 2.1.76's has it). */
const CLAUDE_NAME_SINCE = [2, 1, 76] as const;
/**
 * Whether this claude takes `--name`, without starting it where the version is on disk: the native install's
 * `…/versions/<x.y.z>` (what `~/.local/bin/claude` links to) or the npm package's package.json. Otherwise its `--help`.
 */
export function claudeTakesName(binaryPath: string, help: (binary: string) => string | null = binary => cliHelp(binary)): boolean {
  let version: string | null = null;
  try {
    const real = realpathSync(binaryPath);
    version = /\/versions\/(\d+\.\d+\.\d+)$/.exec(real)?.[1] ?? null;
    const nm = /^(.*\/node_modules\/@anthropic-ai\/claude-code)\//.exec(real)?.[1];
    if (!version && nm) {
      const pkg = JSON.parse(readFileSync(join(nm, "package.json"), "utf8")) as { version?: unknown };
      version = typeof pkg.version === "string" ? /^(\d+\.\d+\.\d+)/.exec(pkg.version)?.[1] ?? null : null;
    }
  } catch { version = null; }
  if (version) {
    const v = version.split(".").map(Number);
    for (let i = 0; i < 3; i++) if (v[i] !== CLAUDE_NAME_SINCE[i]) return v[i]! > CLAUDE_NAME_SINCE[i]!;
    return true;
  }
  const text = help(binaryPath);
  return text !== null && helpOption(text, "--name").listed;
}
/**
 * The `--name` for this launch, or null. Only on a claude that takes `--name` (claudeTakesName: 2.1.76+; an older CLI
 * exits on an unknown option). A resumed session (`transcript`: its file; "unknown": resumed, file not known) keeps a title a
 * person gave it (/rename): it is named only when its title is none, AgEnD's first message, or the name AgEnD last gave
 * this agent (kept in the instance folder, so a renamed agent's session follows the new name).
 */
export function claudeSessionNameArg(config: Pick<CliBackendConfig, "instanceName" | "displayName">, instanceDir: string,
  binaryPath: string, transcript: string | null, takesName: (binary: string) => boolean = binary => claudeTakesName(binary)): string | null {
  const name = claudeSessionName(config);
  if (!name || !takesName(binaryPath)) return null;
  if (transcript !== null) {
    const title = transcript === "unknown" ? "unreadable" : claudeSessionTitle(transcript);
    if (title === "unreadable") return null;
    let given: string | null = null;
    try { given = readFileSync(join(instanceDir, CLAUDE_SESSION_NAME_FILE), "utf8").trim() || null; } catch { /* none yet */ }
    if (title !== null && title !== name && title !== given && !AGEND_FIRST_MESSAGE_TITLE.test(title)) return null;
  }
  try { writeFileSync(join(instanceDir, CLAUDE_SESSION_NAME_FILE), name + "\n"); } catch { /* a missing record only means a later rename is kept */ }
  return name;
}

/**
 * The live input box's frame: the row index (in `pane.split("\n")`) of its upper and lower rule. The same structural
 * reading readClaudeInputBox makes, so a `❯` row in the history above is never taken for the box (M-5063).
 */
export function claudeInputBoxFrame(pane: string): { top: number; bottom: number } | null {
  const all = claudeRows(pane).map(row => row.trimEnd());
  // The background agents' session list sits under the footer; with it counted, two agents hid the box and every
  // delivery waited for all of them to finish (the leader, 2026-10-27).
  const rows = all.slice(0, all.length - claudeSessionListRows(all));
  let bottom = -1;
  for (let i = rows.length - 1, footer = 0; i >= 0; i--) {
    if (CLAUDE_BOX_RULE.test(rows[i]!)) { bottom = i; break; }
    if (rows[i]!.trim() !== "" && ++footer > CLAUDE_BOX_FOOTER_MAX_ROWS) return null;
  }
  if (bottom < 1) return null;
  let top = -1;
  for (let i = bottom - 1; i >= 0 && bottom - i <= CLAUDE_BOX_MAX_ROWS + 1; i--) {
    if (claudeBoxTop(rows[i]!, rows[bottom]!)) { top = i; break; }
  }
  if (top < 0 || bottom - top < 2) return null;
  if (!/^❯(?:[\u00a0 ]|$)/.test(rows[top + 1]!)) return null;
  // Every row after the prompt row is blank or a two-space continuation, as readClaudeInputBox requires: anything else
  // (an answer's `●` row between two rules) is not the box, and no filter may make it one (Prism r2).
  for (let i = top + 2; i < bottom; i++) if (rows[i] !== "" && !rows[i]!.startsWith("  ")) return null;
  return { top, bottom };
}

export function readClaudeInputBox(pane: string): InputBox | null {
  const frame = claudeInputBoxFrame(pane);
  if (!frame) return null;
  const { top, bottom } = frame;
  const rows = claudeRows(pane).map(row => row.trimEnd());
  const inner = rows.slice(top + 1, bottom);
  const first = /^❯(?:[\u00a0 ](.*))?$/.exec(inner[0]!);
  if (!first) return null;
  const lines = [first[1] ?? ""];
  for (const row of inner.slice(1)) {
    if (row === "") lines.push("");
    else if (row.startsWith("  ")) lines.push(row.slice(2));
    else return null;
  }
  let text = lines.join("\n").trimEnd();
  const placeholder = text === CLAUDE_QUEUED_PLACEHOLDER;
  if (placeholder) text = "";
  const box: InputBox = { text, collapsedPastes: text.match(CLAUDE_COLLAPSED_PASTE)?.length ?? 0 };
  if (placeholder && claudeQueueBlockAbove(rows, top)) box.queued = true;
  return box;
}

/**
 * M-5712: a permission prompt that waits behind text somebody left in the input box. Claude then takes the cursor off its
 * answers, so no dialog matches, and says so in its own footer, the row right above the box. Read from there and by exact
 * indent (footer 2, answers 3): the same rows quoted in the conversation are indented further, or not next to the box.
 * Real frames: perm-unsent-waiting, perm-then-paste and danger-then-paste, 2.1.339 to 2.1.346.
 */
export function claudePromptBehindUnsentText(pane: string): boolean {
  const frame = claudeInputBoxFrame(pane);
  if (!frame || !readClaudeInputBox(pane)?.text.trim()) return false;
  const rows = claudeRows(pane).map(row => row.trimEnd());
  const above = (from: number): number => { let i = from - 1; while (i >= 0 && rows[i] === "") i--; return i; };
  const footer = above(frame.top);
  if (footer < 0 || !/^ {2}Send or clear your message to answer(?: · |$)/.test(rows[footer]!)) return false;
  let answer = above(footer);
  while (answer >= 0 && /^ {5,}\S/.test(rows[answer]!)) answer--;   // a long answer goes on in the next rows
  return answer >= 0 && /^ {3}\d+\. \S/.test(rows[answer]!);
}

/**
 * Whether Claude's own queue block is attached to the box whose upper rule is rows[top] (#1169): walking up from the
 * box, past at most one spinner/retry row and its `⎿` tip rows, the next row is the queue marker. Paired with the
 * placeholder only Claude paints in the box while it holds a queue, this is a queue the CLI owns — never a reply that
 * merely prints the marker's words (a quoted `ctrl+x ctrl+s to send now` above an empty box is not one).
 */
function claudeQueueBlockAbove(rows: readonly string[], top: number): boolean {
  let spinner = false;
  for (let i = top - 1; i >= 0; i--) {
    const row = rows[i]!;
    // The marker first: 2.1.326 paints it as a `⎿` row, which would otherwise pass as a tip.
    if (CLAUDE_QUEUE_MARKER_ROW.test(row)) return true;
    if (row.trim() === "" || CLAUDE_STATUS_TIP_ROW.test(row)) continue;
    if (!spinner && CLAUDE_STATUS_SPINNER_ROW.test(row)) { spinner = true; continue; }
    return false;
  }
  return false;
}

/** The footer every confirm-style select dialog ends with (trust, bypass, MCP, resume, …). */
const CLAUDE_CONFIRM_FOOTER = /^[ \t]*[Ee]nter to confirm · [Ee]sc to cancel[ \t]*$/;   // M-4359: 2.1.341 lower-cases the keys

/**
 * M-5340: Claude's optional rating question, live right above an EMPTY input box (29 real frames, 2.1.35x and before):
 *
 *   ✻ Worked for 2m 39s · done 10:43 AM         (or the live spinner; blank and `⎿` tip rows may follow it)
 *
 *   ● How is Claude doing this session? (optional)
 *     1: Bad    2: Fine   3: Good   0: Dismiss
 *                                       (blank, or a right-aligned notice)
 *   ──────────────────────────────  (the input box)
 *
 * One digit answers it. With a draft in the box the digit would be typed into the draft, so that is not a match. The
 * launch turns the question off; this answers one that shows anyway. Only 0 is ever sent. The follow-up that asks to
 * share the transcript has no entry on purpose: AgEnD never answers it.
 *
 * M-5354: a reply that quotes the two lines looks the same down to the box, but it stands under the message it answers,
 * not under a status row, so the status row is required (all 29 frames have it).
 */
const CLAUDE_SURVEY_TITLE = /^● How is Claude doing this session\? \(optional\)$/m;
const CLAUDE_SURVEY_OPTIONS = /^  1: Bad +2: Fine +3: Good +0: Dismiss$/;
/** Claude's own row at column 0 with a spinner glyph: the live spinner, or the finished turn's `✻ Worked for …`. */
const CLAUDE_SURVEY_STATUS_ROW = /^[✻✽✢·✶*] \S/;
/** The rows above the box when the question's two lines stand right there and the box holds exactly `text`. */
function claudeSurveyLinesAbove(pane: string, text: string): string[] | null {
  const frame = claudeInputBoxFrame(pane);
  if (!frame || readClaudeInputBox(pane)?.text !== text) return null;
  const rows = claudeRows(pane).map(row => row.trimEnd());
  return CLAUDE_SURVEY_TITLE.test(rows[frame.top - 3] ?? "") && CLAUDE_SURVEY_OPTIONS.test(rows[frame.top - 2] ?? "")
    ? rows.slice(0, frame.top - 3) : null;
}
export function claudeSurveyActive(pane: string): boolean {
  const above = claudeSurveyLinesAbove(pane, "");
  const status = above?.reverse().find(row => row.trim() !== "" && !CLAUDE_STATUS_TIP_ROW.test(row));
  return status !== undefined && CLAUDE_SURVEY_STATUS_ROW.test(status);
}
/** M-5354: how long after its 0 AgEnD still takes a lone 0 under the question for its own. */
const CLAUDE_SURVEY_LEFTOVER_MS = 60_000;

export interface ClaudeChoiceDialogState {
  /** The dialog is the live, bottom-most interactive region. */
  active: boolean;
  /** Where the cursor sits: the first (declining) row, the second (accepting) row, or neither. */
  cursor: "decline" | "accept" | "unknown";
  /** The declining row's label — "No, exit" normally, a different one for the trust backstop variant. */
  declineLabel: string | null;
}

/**
 * A two-option confirm dialog: title text somewhere above, then exactly
 *   [❯] <decline row>
 *   [❯] <accept row>
 * then the confirm footer as the LAST row on screen. The decline option is
 * listed first and holds the cursor by default (`cancelFirst`, `focus:"cancel"`
 * in the binary), which is why a bare Enter is never the right answer here.
 */
function claudeChoiceDialogState(
  pane: string,
  title: RegExp,
  declineRow: RegExp,
  acceptRow: RegExp,
): ClaudeChoiceDialogState {
  const none: ClaudeChoiceDialogState = { active: false, cursor: "unknown", declineLabel: null };
  const rows = claudeRows(pane);
  if (rows.length < 4 || !CLAUDE_CONFIRM_FOOTER.test(rows[rows.length - 1])) return none;
  let end = rows.length - 2;
  while (end >= 0 && rows[end].trim() === "") end--;
  if (end < 1) return none;
  const decline = declineRow.exec(rows[end - 1]);
  const accept = acceptRow.exec(rows[end]);
  if (!decline || !accept) return none;
  // The title must belong to THIS dialog: close above the options, with no
  // composer row (`❯` alone) in between.
  const above = rows.slice(Math.max(0, end - 1 - 30), end - 1);
  let titleAt = -1;
  for (let i = above.length - 1; i >= 0; i--) if (title.test(above[i])) { titleAt = i; break; }
  if (titleAt < 0) return none;
  if (above.slice(titleAt).some(r => /^[ \t]*❯[ \t]*$/.test(r))) return none;
  const declineCursor = decline[1] !== undefined;
  const acceptCursor = accept[1] !== undefined;
  const cursor = declineCursor === acceptCursor ? "unknown" : declineCursor ? "decline" : "accept";
  return { active: true, cursor, declineLabel: decline[2] };
}

// Session access is never workspace trust. Hold even the first paint without a cursor.
// Only a complete, live frame for this launch and this literal path gets buttons.
export function additionalFolderDialog(path: string, launch: string): RuntimeDialog {
  const pattern = /^\s*Adding a new directory:|^\s*(?:[❯›]\s*)?(?:No, start without it|Yes, add it)\s*$/m;
  const identity = "claude-reference:" + createHash("sha256").update(JSON.stringify([launch, path])).digest("hex");
  const remoteCard = (pane: string): RemoteQuestionCard | null => {
    if (readClaudeInputBox(pane)) return null;
    const rows = pane.split("\n").map(r => r.trim()).filter(Boolean);
    if (!/^─+$/.test(rows[0] ?? "") || rows[1] !== "Adding a new directory:" || rows[2] !== path
        || rows.at(-1) !== "enter to confirm · esc to exit") return null;
    const cursor = rows.at(-3) === "❯ No, start without it" && rows.at(-2) === "Yes, add it" ? 0
      : rows.at(-3) === "No, start without it" && rows.at(-2) === "❯ Yes, add it" ? 1 : null;
    if (cursor === null || !["Learn more", "Security guide: https://code.claude.com/docs/en/security"].includes(rows.at(-4) ?? "")) return null;
    if (rows.slice(3, -4).join(" ") !== "This session hasn't worked here before. Is this a directory you created or one you trust? "
      + "Claude Code'll be able to read, edit, and execute files here. Its skills, commands, and agents load and can run commands, and so can the git settings of its repository. "
      + "Your answer holds for this session. Starting Claude Code in this directory and trusting it there lasts, and covers its whole repository or everything below it.") return null;
    return {
      kind: "question", identity, title: t("card.reference_title"),
      question: [t("card.reference_title"), path, t("card.reference_warning")].join("\n"),
      options: ["No, start without it", "Yes, add it"].map((title, i) => ({ n: i + 1, title, recommended: false, description: null })),
      page: "options", cursor, freeText: false, typed: null, rowWidth: 0, noSkip: true, webOnly: true, humanOnly: true,
    };
  };
  return {
    pattern, isActive: pane => !readClaudeInputBox(pane) && pattern.test(pane), remoteCard,
    description: "Claude Code additional folder session access",
    keys: [], humanOnly: true, holdOnly: true, inputBlocked: true, blocksDelivery: true, interactionKind: "permission",
  };
}

// M-4821: 2.1.353 rewrote the dialog. Its titles are rows of their own: "Trust this folder?" (a plain folder or a repository
// root), "Trust this repository?" (a subfolder of a repository: the path shown is the repository's root), "Trust this
// repository and your home folder?" and "Trust every worktree listed in this folder, now or later?" (the binary's strings).
const TRUST_TITLE = new RegExp("Accessing workspace:|Quick safety check: Is this a project you created or one you trust"
  + "|^[ \\t]*(?:Trust this (?:folder|repository(?: and your home folder)?)|Trust every worktree listed in this folder, now or later)\\?[ \\t]*$");
// "No, exit" normally; "No, continue without these permissions" when the folder
// was already trusted but its repo config still asks for confirmation (backstop).
// M-4821: 2.1.353's backstop reads "No, continue without its permissions"; its other non-exiting declines are "No, continue
// without trusting the repository" and "No, continue without this folder's plugins and agent hooks".
const TRUST_DECLINE_ROW = /^[ \t]*([❯›])?[ \t]*(No, exit|No, continue without (?:these|its) permissions|No, continue without trusting the repository|No, continue without this folder's plugins and agent hooks)[ \t]*$/;
// 2.1.334 (M-4089): launched in a subfolder of a git repository (its root is not the launch folder; flag tengu_quiet_zebra,
// default on), the row reads "Yes, I trust this folder and its repository" when it fits the width, else the short label.
// M-4821: 2.1.353 accepts with "Yes, I trust this repository", "Yes, I trust this repository and my home folder" or "Yes,
// trust every listed worktree" — all wider than this folder, and all answered the same way (below).
const TRUST_ACCEPT_ROW = /^[ \t]*([❯›])?[ \t]*(?:Yes, I trust this folder(?: and its repository)?|Yes, I trust this repository(?: and my home folder)?|Yes, trust every listed worktree)[ \t]*$/;
export const claudeTrustDialogState = (pane: string): ClaudeChoiceDialogState =>
  claudeChoiceDialogState(pane, TRUST_TITLE, TRUST_DECLINE_ROW, TRUST_ACCEPT_ROW);
const BYPASS_TITLE = /WARNING: Claude Code running in Bypass Permissions mode/;
const BYPASS_DECLINE_ROW = /^[ \t]*([❯›])?[ \t]*(No, exit)[ \t]*$/;
const BYPASS_ACCEPT_ROW = /^[ \t]*([❯›])?[ \t]*Yes, I accept[ \t]*$/;
export const claudeBypassDialogState = (pane: string): ClaudeChoiceDialogState =>
  claudeChoiceDialogState(pane, BYPASS_TITLE, BYPASS_DECLINE_ROW, BYPASS_ACCEPT_ROW);

// Down+Enter lands on the accepting row ONLY from the declining row; with the
// cursor already on the accepting row a Down would wrap it back to "No, exit".
// M-5362 (the user's decisions, hmsg-07aa3ede and hmsg-a43fdf83): every folder-trust question is answered Yes for an agent's
// folder, whatever it covers: the folder, its repository, a repository that holds the home folder, every listed worktree.
// The one No: "continue without these permissions" asks about tools the folder pre-approves, not about trust; it keeps the
// existing trust and moves on, so a bare Enter there is right.
const trustKeepsPermissionsOut = (s: ClaudeChoiceDialogState): boolean => /^No, continue without (?:these|its) permissions$/.test(s.declineLabel ?? "");
const trustOnDecline = (pane: string): boolean => { const s = claudeTrustDialogState(pane); return s.active && s.cursor === "decline" && !trustKeepsPermissionsOut(s); };
const trustOnContinue = (pane: string): boolean => { const s = claudeTrustDialogState(pane); return s.active && s.cursor === "decline" && trustKeepsPermissionsOut(s); };
const trustOnAccept = (pane: string): boolean => { const s = claudeTrustDialogState(pane); return s.active && s.cursor === "accept"; };
const trustUnknown = (pane: string): boolean => { const s = claudeTrustDialogState(pane); return s.active && s.cursor === "unknown"; };
const bypassOnDecline = (pane: string): boolean => { const s = claudeBypassDialogState(pane); return s.active && s.cursor === "decline"; };
const bypassOnAccept = (pane: string): boolean => { const s = claudeBypassDialogState(pane); return s.active && s.cursor === "accept"; };
const bypassUnknown = (pane: string): boolean => { const s = claudeBypassDialogState(pane); return s.active && s.cursor === "unknown"; };

/**
 * M-4101: 2.1.334's start-up nudge in manual (default) permission mode, captured at AgEnD's 120 columns:
 *
 *    ────────────────────────────────
 *      Make auto mode your default permission mode?
 *
 *      Auto mode lets Claude handle permission prompts automatically. …
 *
 *      ❯ Yes, set auto mode as my default permission mode
 *        No, keep manual mode
 *      Not answered yet · ↑/↓ to choose · Esc to cancel           (the footer is not always painted)
 *
 * Its `❯` passed for the ready prompt, so a launch was declared ready at it and the first delivery typed into it. AgEnD
 * answers "No, keep manual mode" (M-4112: or "No, keep plan mode" / "No, keep accept edits", when the person's user
 * settings chose that mode): the permission mode stays the one the agent was launched with (Claude records
 * `hasSeenAutoDefaultNudge` and does not ask again). Down only from the Yes row (no wrap-around), Enter only on the No
 * row; any other shape of it is held for a person.
 */
export interface ClaudeAutoModeNudgeState { active: boolean; cursor: "yes" | "no" | "unknown" }
const AUTO_NUDGE_TITLE = /^[ \t]*Make auto mode your default permission mode\?[ \t]*$/;
const AUTO_NUDGE_YES = /^[ \t]*([❯›])?[ \t]*Yes, set auto mode as my default permission mode[ \t]*$/;
// M-4112: the No row names the mode the person's user settings chose ("manual mode", "plan mode", "accept edits").
// M-5959: 2.1.358's bypassPermissions nudge ("Yes, use auto mode next time too" / "No, keep bypass and don't ask again") stays holdOnly.
const AUTO_NUDGE_NO = /^[ \t]*([❯›])?[ \t]*No, keep (?:manual mode|plan mode|accept edits)[ \t]*$/;
// M-4594: 2.1.347 paints its own footer under the two options ("enter to confirm · esc to decline"); before, the nudge had
// none (or the "↑/↓ to choose · Esc to cancel" one). Either way it is the dialog's last row, read past like the other.
const AUTO_NUDGE_FOOTER = /^[ \t]*(?:(?:Not answered yet · )?↑\/↓ to choose · [Ee]sc to cancel|[Ee]nter to confirm · [Ee]sc to decline)[ \t]*$/;
const DIALOG_TOP_RULE = /^[ \t]*─{20,}[ \t]*$/;
/** A composer below a dialog's title means the title is a quote, not the live dialog. */
const composerRow = (row: string): boolean => /^[ \t]*[─━╌]{20,}[ \t]*$/.test(row) || /^[ \t]*❯[ \t]*$/.test(row);
/** The last row at or above `from` matching `title`, directly under a dialog's top rule; -1 when none. */
function claudeDialogTitleAt(rows: readonly string[], title: RegExp, from: number): number {
  for (let i = from; i >= 1; i--) if (title.test(rows[i]!)) return DIALOG_TOP_RULE.test(rows[i - 1]!) ? i : -1;
  return -1;
}
export function claudeAutoModeNudgeState(pane: string): ClaudeAutoModeNudgeState {
  const none: ClaudeAutoModeNudgeState = { active: false, cursor: "unknown" };
  const rows = claudeRows(pane);
  let end = rows.length - 1;
  if (end >= 0 && AUTO_NUDGE_FOOTER.test(rows[end]!)) { end--; while (end >= 0 && rows[end]!.trim() === "") end--; }
  if (end < 3) return none;
  const yes = AUTO_NUDGE_YES.exec(rows[end - 1]!), no = AUTO_NUDGE_NO.exec(rows[end]!);
  if (!yes || !no) return none;
  const title = claudeDialogTitleAt(rows, AUTO_NUDGE_TITLE, end - 2);
  if (title < 0 || end - 1 - title > 12) return none;
  // Between the title and the options: only the dialog's own prose (or blank rows) — no option, cursor or composer.
  if (rows.slice(title + 1, end - 1).some(row => /^[ \t]*[❯›]/.test(row) || composerRow(row))) return none;
  const onYes = yes[1] !== undefined, onNo = no[1] !== undefined;
  return { active: true, cursor: onYes === onNo ? "unknown" : onYes ? "yes" : "no" };
}
const autoNudgeOnYes = (pane: string): boolean => { const s = claudeAutoModeNudgeState(pane); return s.active && s.cursor === "yes"; };
const autoNudgeOnNo = (pane: string): boolean => { const s = claudeAutoModeNudgeState(pane); return s.active && s.cursor === "no"; };
/** The nudge's title live at the bottom (under its top rule, no composer below) in any shape the strict reader does not answer. */
const autoNudgeHeld = (pane: string): boolean => {
  const rows = claudeRows(pane);
  const title = claudeDialogTitleAt(rows, AUTO_NUDGE_TITLE, rows.length - 1);
  if (title < 0 || rows.length - title > 24 || rows.slice(title + 1).some(composerRow)) return false;
  return !autoNudgeOnYes(pane) && !autoNudgeOnNo(pane);
};
export const CLAUDE_AUTO_MODE_NUDGE_PATTERN = /Make auto mode your default permission mode\?/;
// Each entry stands on its own (#4753 review N2): Down is active only on the Yes cursor and Enter only on the No cursor,
// whatever the order the tables read them in.
const CLAUDE_AUTO_MODE_NUDGE_ENTRIES: StartupDialog[] = [
  { pattern: CLAUDE_AUTO_MODE_NUDGE_PATTERN, isActive: autoNudgeOnYes, keys: ["Down"], blocksDelivery: true, inputBlocked: true,
    description: "Claude auto-mode nudge — move the cursor to 'No, keep <mode>'" },
  { pattern: CLAUDE_AUTO_MODE_NUDGE_PATTERN, isActive: autoNudgeOnNo, keys: ["Enter"], blocksDelivery: true, inputBlocked: true,
    description: "Claude auto-mode nudge — confirm 'No, keep <mode>' (the permission mode stays as launched)" },
  { pattern: CLAUDE_AUTO_MODE_NUDGE_PATTERN, isActive: autoNudgeHeld, keys: [], holdOnly: true, blocksDelivery: true, inputBlocked: true,
    description: "Claude auto-mode nudge (unrecognised shape) — holding for a person, never auto-selecting" },
];

/**
 * M-4101: 2.1.334 in Auto mode behind ANTHROPIC_BASE_URL (a gateway), when a tool call needs the server-side safety check:
 *
 *    ────────────────────────────────
 *      Auto mode can't check actions in this session
 *      Auto mode's safety check runs on the server. Your requests go through <host>, and the check isn't getting through.
 *      … (stay and approve each action yourself, or leave for accept edits mode, which has no safety check)
 *      Enter to stay in auto mode · shift+Tab to leave for accept edits mode and stop · Esc to cancel
 *
 * Every key here changes how the agent's actions are approved (shift+Tab drops the safety check altogether), so AgEnD
 * never answers it: held for a person (Needs you), and no delivery types into it. Recognised by its title under the
 * dialog's top rule near the bottom of the pane, with no composer below it (a quote is followed by the real composer).
 */
const AUTO_GATEWAY_TITLE = /^[ \t]*Auto mode can't check actions in this session[ \t]*$/;
export const CLAUDE_AUTO_MODE_GATEWAY_PATTERN = /Auto mode can't check actions in this session/;
export function claudeAutoModeGatewayActive(pane: string): boolean {
  const rows = claudeRows(pane);
  const title = claudeDialogTitleAt(rows, AUTO_GATEWAY_TITLE, rows.length - 1);
  return title >= 0 && rows.length - title <= 30 && !rows.slice(title + 1).some(composerRow);
}

/**
 * M-4238: 2.1.339 binds a conversation to the Claude account that started it (a `session-owner` row in the transcript).
 * Resumed under another account — a credential-profile switch carries the transcript over (claude-carry.ts) — it asks
 * at once, before any message. Captured on 2.1.339 (two accounts of one org; tests/fixtures/claude-2.1.339-account-m4238):
 *
 *      ▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔
 *        This session belongs to another account
 *        Started as    another account
 *        Logged in as  <email> (<organization>)
 *        ❯ Exit Claude Code                                   ← the cursor starts here
 *          Change login
 *          Copy to <email> (<organization>) and continue
 *        Enter to confirm · Esc to exit                       ← Esc exits too
 *
 * The options are not numbered. "Copy to … and continue" opens a second step, with the cursor on Go Back:
 *
 *        Copy this session to <email> (<organization>)?
 *        Continuing this conversation in a new account shares its history, … Its organization's admins may be able to read it.
 *          Continue
 *        ❯ Go Back
 *        Enter to confirm · Esc to cancel
 *
 * Continue forks the conversation into a new session owned by the current account ("Copied to <email> (<organization>).
 * The original stays with the account that started it."); the next `--continue` resumes the copy with no question.
 *
 * Both steps are held for a person (Needs you): no delivery types into them and no AgEnD Enter or Escape reaches them.
 * The one exception (claudeAccountCopyEntries) is a switch AgEnD itself made for this instance, to exactly the account the
 * screen names. Recognised by its rows near the bottom of the pane, with no composer below them: a quote is followed by
 * the real composer. The labels the binary also holds ("Continue this session as …", "Continue, and don't ask again for
 * …", the long Exit row) count too, in case another variant draws them.
 */
const ACCOUNT_OWNER_TITLE = /^[ \t]*This session belongs to another account[ \t]*$/;
const ACCOUNT_OWNER_OPTION = /^[ \t]*(?:[❯›>][ \t]*)?(?:\d+\.[ \t]+)?(Copy to \S.* and continue[ \t]*$|Continue this session as \S|Continue, and don't ask again for \S|Change login[ \t]*$|Exit Claude Code(?:[ \t]*$|\. You won't be asked again about sessions started as\b))/;
const ACCOUNT_COPY_TITLE = /^[ \t]*Copy this session to (\S.*)\?[ \t]*$/;
const ACCOUNT_COPY_OPTION = /^[ \t]*(❯[ \t]+)?(Continue|Go Back)[ \t]*$/;
export const CLAUDE_ACCOUNT_OWNER_PATTERN = /This session belongs to another account|Copy to \S.* and continue|Continue this session as |Continue, and don't ask again for |Copy this session to /;

export type ClaudeAccountOwnerState =
  /** The first step. `cursor` is the option the `❯` is on (null: none, or more than one); `account` the "Logged in as" text. */
  | { step: "choose"; cursor: "exit" | "change" | "copy" | null; account: string | null; copyTarget: string | null }
  /** The second step: "Copy this session to <target>?". */
  | { step: "confirm"; cursor: "continue" | "back" | null; target: string };

function accountOwnerChoose(rows: readonly string[]): ClaudeAccountOwnerState | null {
  const kinds = new Set<string>();
  let last = -1, cursor: "exit" | "change" | "copy" | null = null, cursors = 0, copyTarget: string | null = null;
  rows.forEach((row, i) => {
    const m = ACCOUNT_OWNER_OPTION.exec(row);
    if (!m) return;
    const label = m[1]!.trim();
    const kind = label.startsWith("Copy to ") ? "copy" : label.startsWith("Change login") ? "change" : label.startsWith("Exit Claude Code") ? "exit" : "continue";
    kinds.add(kind);
    last = i;
    if (kind === "copy") copyTarget = /^Copy to (\S.*) and continue$/.exec(label)?.[1] ?? null;
    if (/^[ \t]*❯/.test(row)) { cursors++; cursor = kind === "continue" ? null : kind; }
  });
  if (last < 0 || kinds.size < 2 || !(kinds.has("copy") || kinds.has("continue"))) return null;
  if (rows.slice(last + 1).some(composerRow)) return null;
  let title = -1;
  for (let i = last - 1; i >= 0; i--) if (ACCOUNT_OWNER_TITLE.test(rows[i]!)) { title = i; break; }
  const logged = title >= 0 ? rows.slice(title + 1, last).map(r => /^[ \t]*Logged in as[ \t]+(\S.*?)[ \t]*$/.exec(r)?.[1]).find(Boolean) ?? null : null;
  return { step: "choose", cursor: cursors === 1 ? cursor : null, account: logged, copyTarget };
}

function accountOwnerConfirm(rows: readonly string[]): ClaudeAccountOwnerState | null {
  let title = -1;
  for (let i = rows.length - 1; i >= 0; i--) if (ACCOUNT_COPY_TITLE.test(rows[i]!)) { title = i; break; }
  if (title < 0 || rows.length - title > 12) return null;
  const below = rows.slice(title + 1);
  if (below.some(composerRow)) return null;
  const options = below.map(r => ACCOUNT_COPY_OPTION.exec(r)).filter((m): m is RegExpExecArray => m !== null);
  if (options.length !== 2 || options[0]![2] !== "Continue" || options[1]![2] !== "Go Back") return null;
  const on = options.filter(m => m[1]);
  return { step: "confirm", cursor: on.length === 1 ? (on[0]![2] === "Continue" ? "continue" : "back") : null, target: ACCOUNT_COPY_TITLE.exec(rows[title]!)![1]! };
}

/** The account question's state, either step; null when neither is the live screen. */
export function claudeAccountOwnerState(pane: string): ClaudeAccountOwnerState | null {
  const rows = claudeRows(pane).slice(-30);
  return accountOwnerConfirm(rows) ?? accountOwnerChoose(rows);
}
export function claudeAccountOwnerDialogActive(pane: string): boolean {
  return claudeAccountOwnerState(pane) !== null;
}

/**
 * M-4417 (Prism #5144): the account dialog read strictly, bottom up, as the live dialog draws it: its footer the last row
 * ("Enter to confirm · Esc to exit" on the first step, "… · Esc to cancel" on the second, keys in either case), one
 * contiguous block of its options just above (blank rows between), then on the first step only "Started as" / "Logged in
 * as" rows up to its title, on the second at most six description rows up to its title, and the dialog's top border right
 * above the title. Nothing of the pane outside that block is read, so a quote, a list or a stale screen above never
 * feeds it. What AgEnD answers by itself and the card a person answers are both built from this.
 */
export type ClaudeAccountDialog =
  | { step: "choose"; question: string; labels: string[]; kinds: Array<"exit" | "change" | "copy" | "continue">; cursor: number | null;
      account: string | null; copyTarget: string | null; identityConflict: boolean }
  | { step: "confirm"; question: string; labels: string[]; cursor: number | null; target: string };
const ACCOUNT_CHOOSE_FOOTER = /^[ \t]*[Ee]nter to confirm · [Ee]sc to exit[ \t]*$/;
const ACCOUNT_CONFIRM_FOOTER = /^[ \t]*[Ee]nter to confirm · [Ee]sc to cancel[ \t]*$/;
const ACCOUNT_DIALOG_BORDER = /^[ \t]*[▔─━]{8,}[ \t]*$/;
const ACCOUNT_IDENTITY_ROW = /^[ \t]*(Started as|Logged in as)[ \t]+(\S.*?)[ \t]*$/;
export function claudeAccountDialog(pane: string): ClaudeAccountDialog | null {
  const rows = claudeRows(pane);
  const last = rows.length - 1;
  if (last < 3) return null;
  const choose = ACCOUNT_CHOOSE_FOOTER.test(rows[last]!), confirm = ACCOUNT_CONFIRM_FOOTER.test(rows[last]!);
  if (!choose && !confirm) return null;
  const option = choose ? ACCOUNT_OWNER_OPTION : ACCOUNT_COPY_OPTION;
  let i = last - 1, gap = 0;
  while (i >= 0 && rows[i]!.trim() === "" && gap < 3) { i--; gap++; }
  const end = i;
  while (i >= 0 && option.test(rows[i]!)) i--;
  const start = i + 1;
  if (start > end) return null;
  const optionRows = rows.slice(start, end + 1);
  const cursors = optionRows.map((r, k) => /^[ \t]*❯/.test(r) ? k : -1).filter(k => k >= 0);
  const cursor = cursors.length === 1 ? cursors[0]! : null;
  let title = -1, account: string | null = null, described = 0, identityConflict = false;
  for (let j = start - 1; j >= 0 && j >= start - 12; j--) {
    const row = rows[j]!;
    if (choose ? ACCOUNT_OWNER_TITLE.test(row) : ACCOUNT_COPY_TITLE.test(row)) { title = j; break; }
    if (row.trim() === "") continue;
    if (choose) {
      const id = ACCOUNT_IDENTITY_ROW.exec(row);
      if (!id) return null;
      // Two "Logged in as" rows that differ: no one identity (Prism #5144) — never acted on; the person's card stays.
      if (id[1] === "Logged in as") { if (account !== null && account !== id[2]) identityConflict = true; account = id[2]!; }
    } else if (++described > 6 || option.test(row)) return null;
  }
  if (title < 1 || !ACCOUNT_DIALOG_BORDER.test(rows[title - 1]!)) return null;
  const question = rows.slice(title, start).map(r => r.trim()).filter(Boolean).join("\n");
  if (confirm) {
    const labels = optionRows.map(r => ACCOUNT_COPY_OPTION.exec(r)![2]!);
    if (labels.join("|") !== "Continue|Go Back") return null;
    return { step: "confirm", question, labels, cursor, target: ACCOUNT_COPY_TITLE.exec(rows[title]!)![1]! };
  }
  const labels = optionRows.map(r => ACCOUNT_OWNER_OPTION.exec(r)![1]!.trim());
  const kinds = labels.map(l => l.startsWith("Copy to ") ? "copy" as const : l.startsWith("Change login") ? "change" as const : l.startsWith("Exit Claude Code") ? "exit" as const : "continue" as const);
  const copies = labels.filter((_, k) => kinds[k] === "copy");
  const copyTarget = copies.length === 1 ? /^Copy to (\S.*) and continue$/.exec(copies[0]!)?.[1] ?? null : null;
  return { step: "choose", question, labels, kinds, cursor, account, copyTarget, identityConflict };
}

/**
 * M-4238 / M-4417: the user's rule (12-08, widened 12-11): Claude's account question is always answered by copying the
 * conversation to the account the dialog names and continuing — after AgEnD's own profile switch, a switch AgEnD did not
 * make, and a cross-organization one alike. Only on a screen that is consistent: on the first step "Logged in as" names
 * the same account as the "Copy to … and continue" option (or is absent), on the second the title names it. One key per
 * screen, each on a verified cursor: Down from Exit / Change login, Enter on Copy; Up from Go Back, Enter on Continue.
 * Never Escape (it exits on the first step), never Enter on any other row. The last Enter puts the choice on the agent's
 * Log tab and its chat (and spends AgEnD's own switch record, when there is one). Anything else falls through to the
 * hold below them, with a card a person answers (claudeAccountOwnerCard).
 */
/**
 * M-4417: the account question as a card a person answers (web, Discord, Telegram), for when AgEnD did not answer it
 * itself (the screen was not consistent enough to act on). The dialog's options are not numbered, so the generic
 * selection card cannot read it. Offered: its continue choices ("Copy to … and continue", or a "Continue this session
 * as …" variant) and "Exit Claude Code", each by its physical row (the cursor walks the real list); "Change login" stays
 * in the pane. The second step offers Continue and Go Back. Esc is never offered: on the first step it exits.
 */
export function claudeAccountOwnerCard(pane: string): RemoteQuestionCard | null {
  const d = claudeAccountDialog(pane);
  if (!d) return null;
  const card = (options: RemoteCardOption[]): RemoteQuestionCard => ({
    kind: "question", identity: createHash("sha256").update(`claude-account-owner:${d.step}\n${d.question}\n${d.labels.join("\n")}`).digest("hex"),
    title: "Claude Code", question: d.question, page: "options", options, freeText: false, cursor: d.cursor, typed: null, rowWidth: 0,
    noSkip: true, webOnly: true, humanOnly: true,
  });
  if (d.step === "confirm") return card(d.labels.map((label, row): RemoteCardOption => ({ n: row + 1, title: label, recommended: false, description: null, row })));
  const options: RemoteCardOption[] = [];
  d.labels.forEach((label, row) => {
    if (d.kinds[row] === "change") return;
    const exit = d.kinds[row] === "exit";
    options.push({ n: options.length + 1, title: label, recommended: false, description: null, row,
      confirmation: { title: label, message: t(exit ? "claude.account_card.exit_confirm" : "claude.account_card.continue_confirm"), confirmLabel: label } });
  });
  if (!options.some(o => d.kinds[o.row!] !== "exit")) return null;
  return card(options);
}

/**
 * M-4417 (Prism #5144): Claude's own success row for a copy to `account` — "∷ Copied to <account>. The original stays
 * with …" at the start of its row — as the newest thing on screen: the last non-blank row above the composer box, with
 * the account dialog gone.
 */
export function claudeAccountCopiedNow(pane: string, account: string): boolean {
  if (claudeAccountOwnerDialogActive(pane)) return false;
  const rows = claudeRows(pane);
  let box = -1;
  for (let i = rows.length - 1; i >= 1; i--) if (/^[ \t]*❯/.test(rows[i]!) && (/^─{10,}/.test(rows[i - 1]!.trim()) || CLAUDE_BOX_TOP_RULE.test(rows[i - 1]!.trim()) || CLAUDE_BOX_TOP_RULE.test(rows[i - 1]!.trimEnd()))) { box = i - 1; break; }
  if (box < 1) return false;
  let i = box - 1;
  while (i >= 0 && rows[i]!.trim() === "") i--;
  const head = `Copied to ${account}. The original stays with`;
  return i >= 0 && /^[●⏺∷][ \t]/.test(rows[i]!) && rows[i]!.replace(/^[●⏺∷][ \t]+/, "").startsWith(head);
}

/** M-4417: how many of Claude's success rows for a copy to `account` the text holds (the freshness baseline counts these). */
export function claudeAccountCopiedRows(text: string, account: string): number {
  const head = `Copied to ${account}. The original stays with`;
  return claudeRows(text).filter(r => /^[●⏺∷][ \t]/.test(r) && r.replace(/^[●⏺∷][ \t]+/, "").startsWith(head)).length;
}

/** M-4417: per backend, the account its account question last named (the lists are rebuilt per scan; this outlives them). */
const accountNamed = new WeakMap<object, string>();
const ACCOUNT_NAMED_NO_BACKEND = {};
function claudeAccountCopyEntries(instanceDir: () => string | null, owner: object = ACCOUNT_NAMED_NO_BACKEND): StartupDialog[] {
  // M-4417 (Prism #5144): only the strictly read dialog, one Copy row, one cursor; the target is that Copy row's account.
  const live = (pane: string): { step: "choose" | "confirm"; cursor: string; account: string } | null => {
    const d = claudeAccountDialog(pane);
    if (!d || d.cursor === null) return null;
    let account: string, cursor: string;
    if (d.step === "choose") {
      if (d.identityConflict || d.copyTarget === null || (d.account !== null && d.account !== d.copyTarget)) return null;
      account = d.copyTarget; cursor = d.kinds[d.cursor]!;
    } else { account = d.target; cursor = d.cursor === 0 ? "continue" : "back"; }
    accountNamed.set(owner, account);
    return { step: d.step, cursor, account };
  };
  const at = (step: "choose" | "confirm", cursors: readonly string[]) => (pane: string): boolean => {
    const s = live(pane);
    return s !== null && s.step === step && cursors.includes(s.cursor);
  };
  // #4958 review F1: each step is its own one-shot claim (verifyAfterKeys + autoResolutionKey). The question shows while
  // Claude is still loading the carried transcript, so a frame can lag behind a key: without a claim the same frame got
  // the same key again — a second Down wraps the list onto Exit, a second Enter on Copy lands on Go Back.
  const base = { pattern: CLAUDE_ACCOUNT_OWNER_PATTERN, blocksDelivery: true, inputBlocked: true, verifyAfterKeys: true } as const;
  return [
    { ...base, isActive: at("choose", ["exit"]), keys: ["Down"], autoResolutionKey: "claude-account-copy-from-exit",
      description: "Claude account question — moving from Exit toward \"Copy to … and continue\"" },
    { ...base, isActive: at("choose", ["change"]), keys: ["Down"], autoResolutionKey: "claude-account-copy-from-change",
      description: "Claude account question — moving from Change login to \"Copy to … and continue\"" },
    { ...base, isActive: at("choose", ["copy"]), keys: ["Enter"], autoResolutionKey: "claude-account-copy-choose",
      description: "Claude account question — choosing \"Copy to … and continue\"" },
    { ...base, isActive: at("confirm", ["back"]), keys: ["Up"], autoResolutionKey: "claude-account-copy-to-continue",
      description: "Claude account copy confirmation — moving to Continue" },
    {
      ...base, isActive: at("confirm", ["continue"]), keys: ["Enter"], autoResolutionKey: "claude-account-copy-confirm",
      description: "Claude account copy confirmation — confirming the copy",
      answerLog: {
        event: "claude_account_copied",
        // M-4417: the account copied to is the one the screen named; AgEnD's own switch record, when there is one, adds its profiles.
        detail: () => { const r = readClaudeAccountSwitch(instanceDir()); return { account: accountNamed.get(owner) ?? r?.account ?? "", ...(r ? { from: r.from ?? "default", to: r.to ?? "default", recorded: true } : { recorded: false }) }; },
      },
      // M-4417 (Prism #5144): the Log tab confirms the copy only once the screen proves it: Claude's own "Copied to <account>."
      // row for exactly that account (the key being accepted is not enough).
      // Bound when the answer is logged (Prism #5144): this answer's account, and Claude's own row for it as the newest thing
      // on screen — the last non-blank row right above the composer box, so an older copy line or a quote never counts.
      answerConfirmed: () => {
        const account = accountNamed.get(owner);
        const dir = instanceDir(), written = dir ? copyOfLaunched({ dataDir: getAgendHome() }, dir) : null;
        return account ? { count: (pane: string) => claudeAccountCopiedRows(pane, account), newest: (pane: string) => claudeAccountCopiedNow(pane, account), ...(written ? { written } : {}) } : null;
      },
      onAnswered: () => { const dir = instanceDir(); if (dir) clearClaudeAccountSwitch(dir); },
    },
  ];
}

/**
 * M-4238: Claude's own notice in the transcript when a message under another account was not sent
 * ("This session belongs to another account, so nothing was sent. …" / "Nothing was sent: this session can't continue on
 * your current sign-in. …"). Anchored to the start of a row so prose quoting it mid-sentence does not match.
 */
const CLAUDE_ACCOUNT_OWNER_NOT_SENT = /^[ \t]*(?:\S[ \t]+)?(?:This session belongs to another account, so nothing was sent\.|Nothing was sent: this session can't continue on your current sign-in\.)/m;

/**
 * M-4111: 2.1.335 in Auto mode, at the first tool call its classifier checks, when the session cannot have the unbilled
 * server-side check (API billing; behind ANTHROPIC_BASE_URL the gateway's host is named):
 *
 *    ────────────────────────────────
 *      We're changing auto mode to no longer charge for classifier requests in Claude Code.
 *      However, this session isn't eligible[ because your requests go through <host>, which isn't compatible …].
 *      Auto mode works for now, and its classifier requests are billed as before. An upcoming release removes …
 *      To fix it … / If this keeps happening, contact support …: <url>
 *      Enter to continue · Esc to cancel
 *
 * (A desktop-managed gateway gets the same screen titled "Auto mode switched to its built-in safety check for this
 * session".) Enter accepts billed classifier requests (Claude records that for a day); Esc stops the turn. AgEnD never
 * answers it: held for a person (Needs you), who gets both choices as buttons, each answered by its own key.
 */
const CLASSIFIER_BILLING_TITLE = /^[ \t]*(?:We're changing auto mode to no longer charge for classifier requests in Claude Code\.|Auto mode switched to its built-in safety check for this session)[ \t]*$/;
const CLASSIFIER_BILLING_FOOTER = /^[ \t]*[Ee]nter to continue · [Ee]sc to cancel[ \t]*$/;
export const CLAUDE_CLASSIFIER_BILLING_PATTERN = /no longer charge for classifier requests|Auto mode switched to its built-in safety check/;
function claudeClassifierBillingTitle(rows: readonly string[]): number {
  const title = claudeDialogTitleAt(rows, CLASSIFIER_BILLING_TITLE, rows.length - 1);
  return title >= 0 && rows.length - title <= 30 && !rows.slice(title + 1).some(composerRow) ? title : -1;
}
export function claudeClassifierBillingActive(pane: string): boolean {
  return claudeClassifierBillingTitle(claudeRows(pane)) >= 0;
}
/** The screen as a card: its words (wrapped rows joined into paragraphs), and Continue (Enter) / Cancel (Esc). */
export function claudeClassifierBillingCard(pane: string): RemoteQuestionCard | null {
  if (pane.length > SELECTION_REQUEST_MAX) return null;
  const rows = claudeRows(pane);
  const title = claudeClassifierBillingTitle(rows);
  if (title < 0 || !CLASSIFIER_BILLING_FOOTER.test(rows[rows.length - 1]!)) return null;
  const body = rows.slice(title, -1);
  if (body.some(row => /[\x00-\x08\x0b-\x1f\x7f\x1b]/.test(row))) return null;
  const paragraphs: string[] = [];
  let open = false;
  for (const row of body) {
    const text = row.trim();
    if (!text) { open = false; continue; }
    if (open) paragraphs[paragraphs.length - 1] += ` ${text}`; else paragraphs.push(text);
    open = true;
  }
  const question = paragraphs.join("\n");
  const option = (n: number, text: string, submitKey: "Enter" | "Escape"): RemoteCardOption => ({ n, title: text, recommended: false, description: null, submitKey });
  return {
    kind: "question", identity: `claude-classifier-billing\n${question}`, title: "Claude Code", question, page: "options",
    options: [option(1, "Continue", "Enter"), option(2, "Cancel", "Escape")],
    freeText: false, cursor: null, typed: null, rowWidth: 0, noSkip: true, webOnly: true, humanOnly: true,
  };
}

/**
 * A trust / Bypass Permissions screen the strict predicates above do NOT
 * recognise (reworded footer, moved or missing cursor, renumbered options).
 * Not answerable — no key is safe without a verified cursor — but it must not
 * pass for "ready" either: the dialog's `❯` satisfies the ready pattern, so an
 * unrecognised shape would be declared ready and the first delivery pasted into
 * it. Identity is the dialog's own text near the bottom of the pane with no
 * composer below it (the input box's rule line, or a `❯` row that is not one of
 * the dialog's options): a transcript quote is always followed by the real
 * composer, a live dialog replaces it.
 */
const CONFIRM_DIALOG_IDENTITY = /Yes, I trust this folder|Yes, I accept|Accessing workspace:|WARNING: Claude Code running in Bypass Permissions mode/;
export function claudeUnrecognisedConfirmActive(pane: string): boolean {
  const tail = claudeRows(pane).slice(-16);
  const at = tail.findIndex(r => CONFIRM_DIALOG_IDENTITY.test(r));
  if (at < 0) return false;
  return !tail.slice(at + 1).some(r =>
    /^[ \t]*[─━╌]{20,}[ \t]*$/.test(r)
    || (/^[ \t]*❯/.test(r) && !/^[ \t]*❯[ \t]*(?:\d+\.|No\b|Yes\b)/.test(r)));
}
const CLAUDE_CONFIRM_IDENTITY_PATTERN = CONFIRM_DIALOG_IDENTITY;

/** Identity/pre-filter patterns for the active predicates above; never authoritative alone. */
export const CLAUDE_TRUST_DIALOG_PATTERN = /Yes, I trust this (?:folder|repository)|Yes, trust every listed worktree/;   // M-4821: 2.1.353's repository rows
export const CLAUDE_BYPASS_DIALOG_PATTERN = /WARNING: Claude Code running in Bypass Permissions mode/;

// First-run onboarding (theme → login → security notes), shown instead of the
// REPL until `hasCompletedOnboarding` is set. The theme picker's `❯ ✔ Dark
// mode` and the login menu's `❯ 1. …` both satisfy the `❯` ready pattern.
const THEME_TITLE = /^[ \t]*Choose the text style that looks best with your terminal[ \t]*$/;
// Rows the theme screen legitimately paints below its title: the hint, the
// seven theme options, the diff preview and its syntax-theme line. M-4644: 2.1.348
// drops the syntax-theme line and ends with a key hint instead
// (`↑/↓ to navigate · enter to continue · ctrl+t to disable highlighting`).
const THEME_BELOW_ROW = /^[ \t]*(?:$|To change this later, run \/theme|[❯›]?[ \t]*(?:✔[ \t]*)?(?:Auto \(match terminal\)|(?:Dark|Light) mode(?: \([^)]*\))?)|[╌─]+|\d+[ \t]+.*|.*Syntax theme:.*|.*Syntax highlighting.*|↑\/↓ to navigate · enter to continue(?: · ctrl\+t to (?:disable|enable) highlighting)?)[ \t]*$/;
export function claudeThemePickerActive(pane: string): boolean {
  const rows = claudeRows(pane);
  let t = -1;
  for (let i = rows.length - 1; i >= 0; i--) if (THEME_TITLE.test(rows[i])) { t = i; break; }
  if (t < 0) return false;
  return rows.slice(t + 1).every(r => THEME_BELOW_ROW.test(r));
}

// The security-notes step ends with a bare "Press Enter to continue…" prompt.
// NOT live-captured (a real capture needs a completed OAuth login): wording is
// taken from the 2.1.286 onboarding component, so keep it exact and anchored.
export function claudeSecurityNotesActive(pane: string): boolean {
  const rows = claudeRows(pane);
  if (rows.length < 2 || !/^[ \t]*Press Enter to continue(?:…|\.\.\.)?[ \t]*$/.test(rows[rows.length - 1])) return false;
  return rows.slice(Math.max(0, rows.length - 16), rows.length - 1).some(r => /^[ \t]*Security notes:[ \t]*$/.test(r));
}

// The terminal-setup offer (shown by onboarding only for some terminals) ends
// with "Enter to confirm · Esc to skip". Source-derived, not live-captured:
// Escape is its documented skip.
export function claudeTerminalSetupActive(pane: string): boolean {
  const rows = claudeRows(pane);
  if (rows.length < 4 || !/^[ \t]*[Ee]nter to confirm · [Ee]sc to skip[ \t]*$/.test(rows[rows.length - 1])) return false;
  const above = rows.slice(Math.max(0, rows.length - 14), rows.length - 1);
  return above.some(r => /^[ \t]*Use Claude Code's terminal setup\?[ \t]*$/.test(r))
    && above.some(r => /No, maybe later with \/terminal-setup/.test(r));
}

/**
 * The CLI parked at a sign-in screen: the login-method menu or the OAuth URL /
 * paste-code prompt (both captured live, 2.1.286). No key can answer these —
 * only a human completing the login — so the daemon reports an auth incident.
 */
export function claudeLoginScreenActive(pane: string): boolean {
  const rows = claudeRows(pane);
  if (rows.length === 0) return false;
  // OAuth URL screen: the paste-code prompt is the last row (to 2.1.325: "Paste code here if prompted >").
  // 2.1.326 draws it as a label over a boxed input with "Esc to go back" under it, and writes "the URL":
  //   Browser didn't open? Use the URL below to sign in (c to copy)
  //   https://claude.com/cai/oauth/authorize?…
  //   Paste code here if prompted
  //   ╭──────╮
  //   │      │
  //   ╰──────╯
  //   Esc to go back
  // 2.1.337 draws the field with no border (M-4172): a bare `>` row (typed text after it) between the label and the footer.
  let paste = -1;
  if (/Paste code here if prompted >[ \t]*$/.test(rows[rows.length - 1])) paste = rows.length - 1;
  else if (/^[ \t]*[Ee]sc to go back[ \t]*$/.test(rows[rows.length - 1])) {   // M-4359: "esc to go back" on 2.1.341
    // Only the input field (and blank rows) between the label and the footer: the box's rows, or ONE bare `>` row (#4846 review:
    // two `>` rows are quoted text, not the field).
    const field: string[] = [];
    for (let i = rows.length - 2; i >= Math.max(0, rows.length - 10); i--) {
      if (/^[ \t]*Paste code here if prompted[ \t]*$/.test(rows[i])) {
        const boxed = field.every(r => /^[ \t]*[╭│╰]/.test(r));
        const bare = field.length === 1 && /^[ \t]*>(?:[ \t]|$)/.test(field[0]!);
        if (boxed || bare) paste = i;
        break;
      }
      if (rows[i].trim() !== "") field.push(rows[i]);
    }
  }
  if (paste >= 0) {
    return rows.slice(Math.max(0, paste - 13), paste)
      .some(r => /Browser didn't open\? Use the url below to sign in|oauth\/authorize/i.test(r));
  }
  // Cloud gateway sign-in (2.1.314 audit capture, unchanged in 2.1.316; claude-2.1.316-gateway-url.pane.txt): the
  // gateway URL screen ends with "Press Enter to connect" (+ " · Esc for other login methods" unless the screen is
  // locked), under its "Cloud gateway" title. It is a sign-in a person finishes, like the menu below.
  // 2.1.326 composes the footer from key hints: "Enter to connect · Esc to go back" (just "Enter to connect" when locked).
  if (/^[ \t]*(?:Press Enter to connect(?: · Esc for other login methods)?|[Ee]nter to connect(?: · [Ee]sc to go back)?)[ \t]*$/.test(rows[rows.length - 1])) {
    return rows.slice(Math.max(0, rows.length - 10), rows.length - 1).some(r => /^[ \t]*Cloud gateway[ \t]*$/.test(r));
  }
  // …and its "Trust gateway <host>?" step (the gateway's certificate fingerprint, the cursor on its No row; from the
  // 2.1.314/2.1.316 source, not reached offline: the rig's gateway stops at its OAuth discovery). Never a key of
  // AgEnD's: trusting a gateway is the person's call.
  // Bottom-anchored: the prompt's own option row is the last row (a quote of it above a composer is not the prompt).
  const NO_ROW = /^[ \t]*[❯›]?[ \t]*(?:\d\.[ \t]*)?No, (?:cancel login|go back)[ \t]*$/;
  if (NO_ROW.test(rows[rows.length - 1])) {
    for (let i = rows.length - 2; i >= Math.max(0, rows.length - 14); i--) {
      if (/^[ \t]*Trust gateway \S+\?[ \t]*$/.test(rows[i])) return true;
    }
  }
  // Login-method menu: only numbered option rows may follow the title.
  let t = -1;
  for (let i = rows.length - 1; i >= 0; i--) if (/^[ \t]*Select login method:[ \t]*$/.test(rows[i])) { t = i; break; }
  if (t < 0) return false;
  const below = rows.slice(t + 1).filter(r => r.trim() !== "");   // a blank row separates title and menu
  // 2.1.326 (/login) adds the dialog's own "Esc to cancel" footer under the options: once, as the last row.
  if (below.length > 0 && /^[ \t]*[Ee]sc to cancel[ \t]*$/.test(below[below.length - 1])) below.pop();
  return below.length >= 2 && below.every(r => /^[ \t]*[❯›]?[ \t]*\d\.[ \t]+\S/.test(r));
}

/**
 * The tail of Claude Code's API-retry status row, from the 2.1.288 renderer:
 * ` · Retrying in ${wait}${resets} · attempt ${n}/${max}`. `wait` is Claude's own
 * duration format (`14s`, `1m 5s`, `4h 59m 3s`, or one unit from five minutes on:
 * `5m`) and `resets` an optional ` (11pm)`. Real rows: `✻ 401 invalid x-api-key
 * · Retrying in 16s · attempt 6/10`, `✻ API error · Retrying in 1s · attempt 2/10`
 * (the first two attempts show a generic message, the status from the third).
 * The wait is validated, not just "some text": a documentation line that merely
 * reads `· Retrying in not a duration · attempt 6/10` is not a retry.
 */
const CLAUDE_RETRY_WAIT = "\\d+(?:\\.\\d+)?[dhms](?: \\d+[dhms])*(?: \\([^)\\n]*\\))?";
/**
 * 2.1.326 lower-cases it and drops the wait when there is none: ` · retrying in ${wait}${resets} · attempt n/m`, or
 * ` · retrying… · attempt n/m` (wait 0). Both spellings, both forms.
 */
const CLAUDE_RETRY_WHEN = `[Rr]etrying(?: in ${CLAUDE_RETRY_WAIT}|…)`;
const CLAUDE_RETRY_SUFFIX = `[ \\t]·[ \\t]${CLAUDE_RETRY_WHEN}[ \\t]·[ \\t]attempt \\d+/\\d+`;
/** The spinner glyphs Claude Code cycles through (six measured frames). */
const CLAUDE_SPINNER_GLYPH = "[✻✽✢·✶*]";
/**
 * What makes a retry row LIVE rather than history or a quotation: it holds the
 * spinner's slot, directly above the composer at the BOTTOM of the pane.
 * Asserted as a lookahead (the match stays the row):
 *
 *  - between the row and the composer's top separator only blank rows, `⎿` rows
 *    (a tip or the todo list under the spinner, never `⎿ Interrupted`), and
 *    Claude's own right-aligned hint rows — `tmux detected · …`, `tmux
 *    focus-events off · …`, `◐ medium · /effort` — which are matched by shape,
 *    not by "indented text";
 *  - then separator, `❯` row(s), separator;
 *  - then footer rows to the end of the pane, with no further separator.
 *
 * The footer's text is NOT the signal (#1239). Without a statusLine a running
 * turn's footer says `esc to interrupt`, but with one Claude Code leaves that
 * hint out, and AgEnD always configures a statusLine (writeConfig): a running
 * turn's footer and an idle one then read the same. The slot is what tells
 * them apart. While a request runs the spinner, or the retry row in its place,
 * sits right above the composer; once the turn ends that row is gone —
 * replaced by the final `● API Error: …`, by the completed-turn row (`✻ Worked
 * for 3m · done …`), or, on Esc, by `⎿ Interrupted`.
 *
 * A retry row in a finished transcript is followed by more history (at least
 * that completed-turn row) before the composer; one inside a quoted TUI is
 * followed by its own separators and composer and then the real composer's,
 * which the footer cannot contain. Either way the lookahead fails.
 */
const CLAUDE_LIVE_TAIL = "\\n(?:[ \\t]*\\n|[ \\t]*⎿(?![ \\t\\u00a0]*Interrupted\\b)[^\\n]*\\n|[ \\t]{10,}(?:tmux (?:detected|focus-events)[^\\n]*|\\S \\w+ · /effort)[ \\t]*\\n)*"
  + CLAUDE_BOX_TOP_RULE_SRC + "[ \\t]*\\n[ \\t]*❯[^\\n]*\\n(?:(?!─{10,})[^\\n]*\\n)*─{10,}[ \\t]*\\n"
  + "(?:(?!─{10,})[^\\n]*\\n)*(?!─{10,})[^\\n]*(?![\\s\\S])";
/** A LIVE retry row whose message starts with one of these HTTP statuses. */
const claudeRetryRow = (statuses: string): RegExp =>
  new RegExp(`^[ \\t]*${CLAUDE_SPINNER_GLYPH}[ \\t]+(${statuses})\\b[^\\n]*?[ \\t]·[ \\t]${CLAUDE_RETRY_WHEN}[ \\t]·[ \\t]attempt (\\d+)/(\\d+)[ \\t]*$(?=${CLAUDE_LIVE_TAIL})`, "im");

/**
 * Claude Code's destructive shell-command confirmation menu.  Claude renders
 * the dangerous-operation warning and the question on separate rows; the
 * question row is the stable identity.  The active-region predicate below
 * adds the stronger bottom anchor and option/footer checks before any key can
 * be sent.
 */
export const CLAUDE_DANGEROUS_COMMAND_PROMPT = /^[ \t]*Do you want to proceed\?[ \t]*$/im;
const DANGER_OPTION_ROW = /^[ \t]*([❯›])?[ \t]*([12])\.[ \t]*(Yes|No)\b[^\n]*$/i;
const DANGER_FOOTER = /Esc(?:ape)?[ \t]+to[ \t]+cancel/i;
/** M-4945: the scroll row a card shows when its command box is cut ("↑ 7 more lines"), alone on its row. */
const DANGER_SCROLL_ROW = /^[ \t]*[↑↓][ \t]*\d+ more lines?[ \t]*$/;

export type ClaudeDangerousCommandCursor = "yes" | "no" | "unknown";
export interface ClaudeDangerousCommandPromptState {
  active: boolean;
  cursor: ClaudeDangerousCommandCursor;
}

/**
 * Return the current interactive danger menu shape.  The menu must have the
 * question immediately followed by exactly the canonical two options and be
 * bottom-anchored: after the two option rows there may only be its footer and
 * blank rows.  This rejects normal output, the three-option permissions menu,
 * and transcript/code snippets that happen to contain the same words.
 * Unknown cursor/order is deliberately a positive detection but is never
 * auto-answered.
 */
export function claudeDangerousCommandPromptState(pane: string): ClaudeDangerousCommandPromptState {
  const rows = pane.replace(/\r/g, "").split("\n");
  let question = -1;
  for (let i = rows.length - 1; i >= 0; i--) {
    if (/^[ \t]*Do you want to proceed\?[ \t]*$/i.test(rows[i])) {
      question = i;
      break;
    }
  }
  if (question < 0) return { active: false, cursor: "unknown" };
  const optionStart = question + 1;
  if (optionStart + 1 >= rows.length || !DANGER_OPTION_ROW.test(rows[optionStart]) || !DANGER_OPTION_ROW.test(rows[optionStart + 1])) {
    return { active: false, cursor: "unknown" };
  }
  const first = DANGER_OPTION_ROW.exec(rows[optionStart]);
  const second = DANGER_OPTION_ROW.exec(rows[optionStart + 1]);
  if (!first || !second) return { active: false, cursor: "unknown" };

  // M-4945: a command taller than the card's box adds one scroll row between "2. No" and the footer ("↑ 7 more lines",
  // Claude 2.1.353, captured): it is the card's own row, not other output.
  const trailing = rows.slice(optionStart + 2).filter(row => row.trim().length > 0);
  const scroll = trailing.findIndex(row => DANGER_SCROLL_ROW.test(row));
  if (scroll >= 0 && scroll < trailing.length - 1) trailing.splice(scroll, 1);
  const active = trailing.length > 0 && trailing.length <= 2 && trailing.every(row => DANGER_FOOTER.test(row));
  if (!active) return { active: false, cursor: "unknown" };

  // Only the canonical 1. Yes / 2. No order is safe to navigate.  A missing
  // or duplicated cursor is an unknown variant and must remain human-held.
  const canonical = first[2] === "1" && first[3].toLowerCase() === "yes"
    && second[2] === "2" && second[3].toLowerCase() === "no";
  if (!canonical) return { active: true, cursor: "unknown" };
  const firstCursor = first[1] !== undefined;
  const secondCursor = second[1] !== undefined;
  if (firstCursor === secondCursor) return { active: true, cursor: "unknown" };
  return { active: true, cursor: firstCursor ? "yes" : "no" };
}

/** The Bash permission prompt's last row: its two hints in either order (2.1.339 swapped them), and any hint after them. */
const CLAUDE_BASH_PERMISSION_FOOTER = /^[ \t]*(?:[Ee]sc to cancel · [Tt]ab to amend|[Tt]ab to amend · [Ee]sc to cancel)(?: · \S.*)?$/;
/** Native 2.1.287 four-choice Bash permission, observed but never approved. */
export function claudeBashPermissionActive(pane: string): boolean {
  const frame = claudeRows(pane);
  // Claude 2.1.358 with --name can leave just the titled composer rule below the hints.
  // Require physical adjacency before dropping blanks, and match the live Bash card's opening width.
  const tail = frame.at(-1) ?? "";
  const named = /^─{4,} \S(?:.*\S)? ─$/.test(tail);
  if (named) {
    if (!CLAUDE_BASH_PERMISSION_FOOTER.test(frame.at(-2) ?? "")) return false;
    frame.pop();
  }
  const rows = frame.filter(row => row.trim() !== "");
  let question = -1;
  for (let i = rows.length - 1; i >= 0; i--) {
    if (/^[ \t]*Do you want to proceed\?[ \t]*$/.test(rows[i])) { question = i; break; }
  }
  // M-4130: while background agents run, the footer adds their hint ("· ctrl+x ctrl+k twice to stop background agents").
  // M-4263: 2.1.339 puts the hints the other way round ("Tab to amend · Esc to cancel").
  if (question < 0 || !CLAUDE_BASH_PERMISSION_FOOTER.test(rows[rows.length - 1])) return false;
  const before = rows.slice(Math.max(0, question - 20), question);
  if (!before.some(row => SHELL_TITLE.test(row))) return false;                                    // M-4130: a subagent's too
  // An option too long for the pane wraps onto indented rows below it (#1239):
  // option 2 names the working directory, so a long path wraps it. A row that
  // does not start a numbered option continues the one above.
  const options: string[] = [];
  for (const row of rows.slice(question + 1, rows.length - 1)) {
    if (/^[ \t]*[❯›]?[ \t]*\d\.[ \t]/.test(row)) options.push(row.trimEnd());
    else if (options.length) options[options.length - 1] += ` ${row.trim()}`;
    else return false;
  }
  // M-4290: three options when auto mode is off (`disableAutoMode: "disable"`, captured from 2.1.340): no "switch to auto
  // mode" row, and No is option 3. With it: four, No is option 4.
  const auto = options.length === 4;
  if (!auto && options.length !== 3) return false;
  // Three options carry no auto-mode row to mark them as Bash's: the shell title must be the current card's own, below its
  // opening rule, never one borrowed from above it, and the card no MCP/Tool use one (#5031 review).
  if ((!auto || named) && !claudeShellCommandCardProven(pane, named ? displayWidth(tail) : undefined)) return false;
  return /^[ \t]*[❯›]?[ \t]*1\.[ \t]+Yes$/.test(options[0])
    // M-4285: or a command-prefix rule ("Yes, and don’t ask again for: mv *"), which 2.1.340 shows for every `mv` under
    // acceptEdits (a mode AgEnD keeps from the person's own settings, M-4112).
    && /^[ \t]*[❯›]?[ \t]*2\.[ \t]+Yes, and (?:always allow access to .+ from this project|don[’']t ask again for: \S.*)$/.test(options[1])
    && (!auto || /^[ \t]*[❯›]?[ \t]*3\.[ \t]+Yes, and switch to auto mode · auto mode handles these prompts for you$/.test(options[2]))
    && (auto ? /^[ \t]*[❯›]?[ \t]*4\.[ \t]+No$/ : /^[ \t]*[❯›]?[ \t]*3\.[ \t]+No$/).test(options[options.length - 1]);
}

/**
 * #1217: Claude's answer to `/exit` while a background task runs (2.1.289,
 * captured from a live pane):
 *
 *    Background work is running
 *    The following will stop when you exit:
 *    shell · python3 - <<'EOF' p="src/…
 *    ❯ 1. Exit and stop tasks
 *      2. Move to background and exit
 *      3. Stay
 *    Enter to confirm · Esc to cancel
 *
 * Enter takes the selected option, so a stray Enter (a delivery's) exits and
 * kills the tasks. Recognised only as a whole, at the bottom of the pane.
 */
export const CLAUDE_BACKGROUND_WORK_EXIT = /^[ \t]*Background work is running[ \t]*$/m;
export function claudeBackgroundWorkExitActive(pane: string): boolean {
  const rows = pane.replace(/\r/g, "").split("\n").filter(row => row.trim() !== "");
  const footer = rows.length - 1;
  if (footer < 4 || !/^[ \t]*[Ee]nter to confirm · [Ee]sc to cancel[ \t]*$/.test(rows[footer])) return false;
  const head = rows.slice(Math.max(0, footer - 12), footer).findIndex(row => CLAUDE_BACKGROUND_WORK_EXIT.test(row));
  if (head < 0) return false;
  const block = rows.slice(Math.max(0, footer - 12), footer).slice(head).join("\n");
  return /^[ \t]*[❯›]?[ \t]*1\.[ \t]+Exit and stop tasks[ \t]*$/m.test(block)
    && /^[ \t]*[❯›]?[ \t]*3\.[ \t]+Stay[ \t]*$/m.test(block);
}

/**
 * Claude's own auto-deny countdown row on a permission prompt (2.1.288–2.1.312 "deny … blocking progress on",
 * 2.1.314 "block … holding up"): the whole row, its ⚠ marker first and its countdown in either form ("M:SS", or
 * "about N minute(s)/second(s)"); the fixed tail is optional (a narrow pane wraps it onto the next row). A command row
 * that merely quotes these words is not this row, and stays part of the request (#2885 review).
 */
export const CLAUDE_AUTO_DENY_COUNTDOWN = /^[ \t]*⚠[ \t]+Claude Code will automatically (?:deny|block) this request in (?:\d+:\d\d|about \d+ (?:minute|second)s?)(?:, to avoid (?:blocking progress on|holding up) an unattended session)?[ \t]*$/;

/** Private request text: excludes history, cursor motion, and native auto-deny countdown. */
/**
 * Prism #5165 P2: a dangerous-command request read only from a complete card — Claude's own warning positively identified
 * in place: the card's top rule, a shell card title as its first row, the command box, the warning (claudeDangerWarning).
 * A repaint that clipped the title or the top of the card gives null, never a shorter "different" request.
 */
function claudeDangerCompleteRequest(pane: string): string | null {
  return claudeDangerWarning(pane) === null ? null : claudeCommandRequestIdentity(pane) || null;
}

function claudeCommandRequestIdentity(pane: string): string {
  const rows = pane.replace(/\r/g, "").split("\n");
  let question = -1;
  for (let i = rows.length - 1; i >= 0; i--) {
    if (/^[ \t]*Do you want to proceed\?[ \t]*$/.test(rows[i])) { question = i; break; }
  }
  let start = question;
  for (let i = question - 1; i >= 0; i--) {
    // M-4130: any shell card title, a subagent's included; else every subagent's request read as the same one.
    if (SHELL_TITLE.test(rows[i])) { start = i; break; }
  }
  // Prism #5165 P2: a card whose title SHELL_TITLE does not take (a new suffix the Esc fallback accepts) is still its own
  // request: from the card's top rule, so its title and command tell two of them apart (never just the shared question).
  if (start === question) {
    for (let i = question - 1; i >= 0; i--) if (/^[ \t]*─{20,}[ \t]*$/.test(rows[i]!)) { start = i + 1; break; }
  }
  return rows.slice(Math.max(0, start), question + 1)
    // The countdown ticks every second: never part of the request. 2.1.314 says "block … to avoid holding up an
    // unattended session" (before: "deny … to avoid blocking progress"), as "M:SS" or "about N minutes/seconds".
    .filter(row => !CLAUDE_AUTO_DENY_COUNTDOWN.test(row))
    .map(row => row.trim()).filter(Boolean).join("\n");
}

/**
 * M-2296: Claude Code 2.1.317's connector file-send safety card (`circuitBreaker: "connectorFileSend"`): an MCP
 * connector call (the email connector's attachments by reference) that would send files from this computer asks
 * first. It is bypass-immune (`bypassImmune: true, waivableInBypass: false` in the bundle), so it appears under
 * --dangerously-skip-permissions too, and its focus starts on "Yes" unless the request defaults to No — an Enter
 * meant for a delivery would send the files. Never answered by AgEnD: held for a person, shown in Needs-you.
 *
 * Shape (2.1.317 bundle: TIe/Rwt/Njo/Ljo/Twt and the `* ` file gutter; chrome as captured from a real MCP card):
 * the card's last question row is "Do you want to proceed?", or a refusal-only variant ending "…no files are sent."
 * (a list too long to show, or a call that does not say which files) or "…or choose No." (a terminal too short to
 * show every file); Yes / No options (numbered, or unnumbered when it defaults to No); the "Esc to cancel" footer
 * last; and, between the card's top and its question, a file row `* "<path>"` / `* the file at "<path>"` or the
 * `* Name may not be what it looks like.` warning (2.1.322: `* Name may use look-alike characters.`), or — since an
 * ordinary name's row carries no `* ` from 2.1.319 on — the card's own lead row `This call sends <N> file(s) from this
 * computer`: the marks of a file-send card that no other card carries. A
 * question variant that only this card asks counts on its own. A Bash card (its own entry) never matches here.
 */
const FILE_SEND_ONLY_QUESTION = /(?:Choose No, and no files are sent\.|or choose No\.)[ \t]*$/;
const FILE_SEND_QUESTION = /(?:Do you want to proceed\?|Choose No, and no files are sent\.|or choose No\.)[ \t]*$/;
/** Pre-filter only (anywhere in the pane); claudeFileSendCardActive decides. */
// M-2306 (Prism nit on #2995): wrap-tolerant (\s+ between words), because the native pane's lifecycle uses this as a
// pre-filter before claudeFileSendCardActive, and a narrow pane wraps the question anywhere ("…Choose" / "No, and …").
export const CLAUDE_FILE_SEND_PATTERN = /Do\s+you\s+want\s+to\s+proceed\?|Choose\s+No,\s+and\s+no\s+files\s+are\s+sent\.|or\s+choose\s+No\./;
// 2.1.319+ (2.1.322 audit): an ordinary name's row is plain `"<path>" (<size>)` — only a look-alike name is `* `-marked —
// so the card's own lead row, "This call sends <N> file(s) from this computer", is a mark too; and 2.1.322 reworded the
// look-alike warning to "Name may use look-alike characters." (2.1.317's wording kept).
// M-3501 (2.1.330): the lead row now reads "Allowing this sends a copy of 1 file / copies of <N> files … through Anthropic"
// (2.1.319–2.1.329: "This call sends <N> file(s) from this computer"); both are the card's own mark for an ordinary name.
const FILE_SEND_MARK = /^[ \t│┃]*\* (?:the file at )?"|^[ \t│┃]*\* Name may not be what it looks like\.|^[ \t│┃]*\* Name may use look-alike characters\.|^[ \t│┃]*This call sends \d+ files?\b|^[ \t│┃]*Allowing this sends (?:a copy of|copies of \d+ files)\b/;
const FILE_SEND_OPTION = /^[ \t]*[❯›]?[ \t]*(?:\d{1,2}\.[ \t]+)?(Yes|No)\b/;
export function claudeFileSendCardActive(pane: string): boolean {
  const rows = claudeRows(pane).filter(row => row.trim() !== "");
  if (!rows.length || !/^[ \t]*[Ee]sc(?:ape)? to cancel\b/.test(rows[rows.length - 1])) return false;
  // The question and the menu above the footer, as one bounded run of rows. A narrow pane wraps the question
  // (#2992 review, Prism P2: "…Choose" / "No, and no files are sent."), and a wrapped row can even look like an
  // option, so every split is tried from the bottom: the menu is the rows below it, the question is what the rows
  // above it read as one line; the first split whose menu parses and whose question is a file-send question wins.
  const block = rows.slice(Math.max(0, rows.length - 1 - 16), rows.length - 1);
  for (let k = 1; k < block.length; k++) {
    const menu = block.slice(block.length - k), above = block.slice(0, block.length - k);
    const titles: string[] = [];
    // The menu's first row is an option. (A wrapped question row may begin "No," too: the split that makes it one
    // leaves "…Choose" as the question, which is no file-send question, so that split never wins.)
    let parses = FILE_SEND_OPTION.test(menu[0]) || /^[ \t]*[❯›]?[ \t]*\d{1,2}\.[ \t]/.test(menu[0]);
    for (const row of menu) {
      const option = FILE_SEND_OPTION.exec(row);
      if (option) { titles.push(option[1]); continue; }
      if (/^[ \t]*[❯›]?[ \t]*\d{1,2}\.[ \t]/.test(row) || /^[ \t]{3,}\S/.test(row)) continue;  // another option, or a wrapped one
      parses = false; break;
    }
    if (!parses || !titles.includes("No")) continue;
    // The question: the rows just above the menu, read as one line (at most six physical rows).
    const question = above.slice(-6).map(row => row.trim()).join(" ");
    if (!FILE_SEND_QUESTION.test(question)) continue;
    const refusalOnly = FILE_SEND_ONLY_QUESTION.test(question);
    // A refusal-only variant may offer No alone; every other shape offers Yes as well.
    if (!titles.includes("Yes") && !refusalOnly) continue;
    // The card's own rows: up from the menu to the rule that opens it (or 40 rows at most).
    const card: string[] = [];
    for (let i = rows.length - 2 - k; i >= 0 && rows.length - 2 - k - i <= 40; i--) {
      if (/^[ \t]*─{20,}[ \t]*$/.test(rows[i])) break;
      card.push(rows[i]);
    }
    if (card.some(row => SHELL_TITLE.test(row))) return false;                                        // M-4130: any shell card
    return refusalOnly || card.some(row => FILE_SEND_MARK.test(row));
  }
  return false;
}

/**
 * M-4095: Claude Code's MCP tool permission card (2.1.334, captured live and in a private rig):
 *
 *    ────────────────────────────────
 *     Tool use
 *     claude-artifacts — Delete this artifact Tool: (MCP)     (a narrow pane truncates it: "… Delete this arti… (MCP)")
 *    ╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌
 *     slug: "<uuid>"                                          (the call's arguments)
 *    ╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌
 *     About the claude-artifacts — Delete this artifact Tool:
 *     │ Permanently delete an artifact the user owns. …
 *     (ctrl+o to expand description)
 *
 *     Permanently delete https://claude.ai/artifact/<id>?     (the tool's own permission note, when it sets one)
 *     Do you want to proceed?
 *     ❯ No                                                    (unnumbered, cursor on No: a tool that always asks,
 *       Yes                                                    even under bypass permissions)
 *
 *     Esc to cancel · Tab to amend
 *
 * Or numbered, in default permission mode: `1. Yes / 2. Yes, and don't ask again for … / 3. No`, which a pane too
 * narrow for option 2 shows as `1. Yes / 2. No` — the same two rows as the dangerous-command menu, which AgEnD answers
 * Down, Enter (No): that silently refused the agent's tool call. Never answered by AgEnD in any shape: an Enter picks
 * whichever row has the cursor (No here, Yes there), and Down, Enter can approve a delete. Held for a person.
 *
 * Recognised only as a whole, at the bottom of the pane: the card's top rule, "Tool use" as its first row and the
 * `(MCP)` tool row under it, "Do you want to proceed?", then only its Yes/No options and the "Esc to cancel" footer.
 */
export interface ClaudeMcpToolPrompt {
  /** The tool row as shown ("<server> — <title> Tool: (MCP)"; truncated with "…" on a narrow pane). */
  tool: string;
  /** The tool's own note right above the question ("Permanently delete <url>?"), wrapped rows joined; null without one. */
  note: string | null;
  /** The call's arguments as shown between the dashed rules (each row trimmed). */
  args: string[];
  /** Option labels in screen order (numbers dropped). */
  options: string[];
  numbered: boolean;
  /** The option row holding `❯`; null when no row or more than one row has it. */
  cursor: number | null;
  /** The card from its top rule to its last option, the option rows' selector blanked, hashed: stable while the cursor moves. */
  identity: string;
  /** The card's rows between its top rule and the question, as shown (for the card reader's every-row check). */
  rows: string[];
}
const MCP_OPTION_NUMBERED = /^[ \t]*([❯›])?[ \t]*(\d)\.[ \t]+(\S.*?)[ \t]*$/;
const MCP_OPTION_PLAIN = /^[ \t]*([❯›])?[ \t]*(Yes|No)[ \t]*$/;

// M-4720 (2.1.349+): when an MCP server or a claude.ai connector asks for authentication during a tool call, Claude Code
// can ask `"<server>" needs you to sign in to use this tool. Sign in now?` (options `Sign in to "<server>"` and a decline,
// "The tool call fails with the permission error; other tools keep working"), or for a missing scope
// `"<server>" needs additional permissions for this tool (it asked for the scope "…"). Re-authenticate now?` (option
// `Re-authenticate in browser`). Its exact layout could not be captured: the modal sits behind a remote feature flag that
// stayed off in the offline rig (there the call just fails: "needs you to sign in again (run /mcp to re-authenticate)").
// So it is matched on the binary's own strings only — the question, then an affirmative option row below it — and held:
// never Enter (that signs in, opening a browser on the fleet's host), never the decline either; a person answers.
/** Pre-filter only: the modal's question, wrap-tolerant. claudeMcpSignin decides. */
export const CLAUDE_MCP_SIGNIN_PATTERN = /needs\s+you\s+to\s+sign\s+in\s+to\s+use\s+this\s+tool\.\s+Sign\s+in\s+now\?|needs\s+additional\s+permissions\s+for\s+this\s+tool\b[\s\S]{0,240}?Re-authenticate\s+now\?/;
/** A question row starts the modal's question: the quoted server first on its row (a box edge allowed), nothing before it. */
const MCP_SIGNIN_QUESTION_START = /^[ \t]*(?:│[ \t]*)?"([^"\n]{1,120})"[ \t]+needs\b/;
/** …or the quoted server alone on its row, `needs` starting the next (the name fit, the next word did not). */
const MCP_SIGNIN_QUESTION_NAME_ROW = /^[ \t]*(?:│[ \t]*)?"[^"\n]{1,120}"[ \t]*(?:│)?[ \t]*$/;
const mcpSigninQuestionStart = (rows: string[], i: number): boolean => MCP_SIGNIN_QUESTION_START.test(rows[i]!)
  || (MCP_SIGNIN_QUESTION_NAME_ROW.test(rows[i]!) && i + 1 < rows.length && /^[ \t]*(?:│[ \t]*)?needs\b/.test(rows[i + 1]!));
const MCP_SIGNIN_QUESTION_FULL = {
  signin: /^"([^"\n]{1,120})" needs you to sign in to use this tool\. Sign in now\?$/,
  stepup: /^"([^"\n]{1,120})" needs additional permissions for this tool \(it asked for the scope "[^"\n]{0,200}"\)\. Re-authenticate now\?$/,
} as const;
/**
 * An option row: an optional cursor, then its number, then the label alone (box edges allowed) — never prose around it.
 * The number is the interactive evidence: a bare label (a transcript quoting the modal) is not an option row.
 */
const MCP_SIGNIN_OPTION_ROW = /^[ \t]*(?:│[ \t]*)?(?:[❯›][ \t]*)?\d\.[ \t]+(\S.*?)[ \t]*(?:│)?[ \t]*$/;
/** After the modal's options nothing else may be live: a new region (a rule), a permission question, a new message or a spinner. */
const MCP_SIGNIN_LATER_REGION = /^[ \t]*(?:─{20,}[ \t]*$|Do you want to proceed\?|[●⏺✻✽✶✳✢][ \t])|^[ \t]*[❯>][ \t]*$/;
const MCP_SIGNIN_CONT_ROW = /^[ \t]*(?:│[ \t]*)?(\S.*?)[ \t]*(?:│)?[ \t]*$/;
export interface ClaudeMcpSignin { variant: "signin" | "stepup"; server: string; question: string; identity: string }
const mcpCell = (row: string, re: RegExp) => re.exec(row)?.[1] ?? null;
/**
 * The modal as the current interactive region, from ONE match: the last question that starts its own row in the pane's
 * last 24 rows (the quoted server may sit alone on its row), read whole (wrapped rows joined) and complete; then, as the
 * next non-blank row, its own numbered affirmative option row — `Sign in to "<the same server>"` for the sign-in
 * question, `Re-authenticate in browser` for the step-up one — whose label may wrap onto the row below; and nothing live
 * after it (no rule, permission question, new message, spinner, ready prompt or later question). Server, variant, question and
 * identity all come from this match. A question quoted in prose (not first on its row, or with no option row of its own
 * below) is not it.
 */
export function claudeMcpSignin(pane: string): ClaudeMcpSignin | null {
  const all = claudeRows(pane);
  const rows = all.slice(Math.max(0, all.length - 24));
  let q = -1;
  for (let i = rows.length - 1; i >= 0; i--) if (mcpSigninQuestionStart(rows, i)) { q = i; break; }
  if (q < 0) return null;
  // The question, its wrapped rows joined, up to the row ending in "now?" (at most 5 rows).
  let text = "", end = -1;
  for (let i = q; i < Math.min(rows.length, q + 5); i++) {
    const cell = mcpCell(rows[i]!, MCP_SIGNIN_CONT_ROW);
    if (cell === null) break;
    text = text ? `${text} ${cell}` : cell;
    if (/ now\?$/.test(text)) { end = i; break; }
  }
  if (end < 0) return null;
  text = text.replace(/\s+/g, " ");
  let variant: ClaudeMcpSignin["variant"] | null = null, server = "";
  for (const v of ["signin", "stepup"] as const) {
    const m = MCP_SIGNIN_QUESTION_FULL[v].exec(text);
    if (m) { variant = v; server = m[1]!.trim(); break; }
  }
  if (!variant || !server) return null;
  // The next non-blank row is the affirmative option row; its label may wrap onto the following row.
  let o = end + 1;
  while (o < rows.length && rows[o]!.trim() === "") o++;
  if (o >= rows.length) return null;
  const label = mcpCell(rows[o]!, MCP_SIGNIN_OPTION_ROW);
  if (label === null) return null;
  const want = variant === "signin" ? `Sign in to "${server}"` : "Re-authenticate in browser";
  let last = o;
  if (label !== want) {
    const next = o + 1 < rows.length ? mcpCell(rows[o + 1]!, MCP_SIGNIN_CONT_ROW) : null;
    // Word-wrapped (a space at the break) or, for a long server name, broken inside the word.
    if (next === null || (`${label} ${next}` !== want && `${label}${next}` !== want)) return null;
    last = o + 1;
  }
  for (let i = last + 1; i < rows.length; i++) if (MCP_SIGNIN_LATER_REGION.test(rows[i]!) || mcpSigninQuestionStart(rows, i)) return null;
  return { variant, server, question: text, identity: `claude-mcp-signin\n${variant}\n${server}\n${text}` };
}
export const claudeMcpSigninActive = (pane: string): boolean => claudeMcpSignin(pane) !== null;
/**
 * The person's way out on Needs you: Skip, which presses Esc (a Claude dialog's cancel: the tool call fails, as its decline
 * says, and the agent carries on). Never Enter (that signs in). The question is the modal's own question.
 */
export function claudeMcpSigninSkipCard(pane: string): RemoteQuestionCard | null {
  if (pane.length > SELECTION_REQUEST_MAX) return null;
  const m = claudeMcpSignin(pane);
  if (!m || /[\x00-\x08\x0b-\x1f\x7f\x1b]/.test(m.question)) return null;
  return {
    kind: "question", identity: m.identity, title: "Claude Code", question: m.question, page: "options",
    options: [{ n: 1, title: t("claude.mcp_signin.skip"), recommended: false, description: null, submitKey: "Escape" }],
    freeText: false, cursor: null, typed: null, rowWidth: 0, noSkip: true, webOnly: true, humanOnly: true,
  };
}
/** The server the modal names (`"authsrv" needs you to sign in …` → "authsrv"); null when it is not on screen. */
export const claudeMcpSigninServer = (pane: string): string | null => claudeMcpSignin(pane)?.server ?? null;
/** Pre-filter only (anywhere in the pane, wrap-tolerant); claudeMcpToolPrompt decides. */
export const CLAUDE_MCP_TOOL_PROMPT_PATTERN = /Do\s+you\s+want\s+to\s+proceed\?/;
export function claudeMcpToolPrompt(pane: string): ClaudeMcpToolPrompt | null {
  const rows = claudeRows(pane);
  const footer = rows.length - 1;
  // M-4263: 2.1.339 puts the amend hint first ("Tab to amend · Esc to cancel"; option 1 only).
  if (footer < 4 || !/^[ \t]*(?:[Tt]ab to amend · )?[Ee]sc(?:ape)? to cancel\b/.test(rows[footer])) return null;
  let question = -1;
  for (let i = footer - 1; i >= Math.max(0, footer - 16); i--) {
    if (/^[ \t]*Do you want to proceed\?[ \t]*$/.test(rows[i])) { question = i; break; }
  }
  if (question < 0) return null;
  // The options: every non-blank row between the question and the footer. Numbered rows may wrap (option 2 names
  // the working directory): a deeper-indented row with no number continues the option above.
  const optionRows = rows.slice(question + 1, footer).filter(row => row.trim() !== "");
  const options: string[] = [];
  const cursors: number[] = [];
  const numbered = optionRows.length > 0 && MCP_OPTION_NUMBERED.test(optionRows[0]);
  for (const row of optionRows) {
    const m = numbered ? MCP_OPTION_NUMBERED.exec(row) : MCP_OPTION_PLAIN.exec(row);
    if (m) {
      if (numbered && Number(m[2]) !== options.length + 1) return null;
      if (m[1]) cursors.push(options.length);
      options.push(numbered ? m[3] : m[2]);
    } else if (numbered && options.length && /^[ \t]{4,}\S/.test(row)) {
      options[options.length - 1] += ` ${row.trim()}`;
    } else return null;
  }
  if (numbered) {
    if (options.length < 2 || options.length > 3 || !/^Yes\b/.test(options[0]) || options[options.length - 1] !== "No") return null;
  } else if (options.length !== 2 || !options.includes("Yes") || !options.includes("No")) return null;
  // The card: up from the question to its top rule, "Tool use" its first row, the (MCP) tool row next.
  let top = -1;
  for (let i = question - 1; i >= 0; i--) {
    if (/^[ \t]*─{20,}[ \t]*$/.test(rows[i])) { top = i; break; }
  }
  if (top < 0) return null;
  const card = rows.slice(top + 1, question);
  if (card.some(row => SHELL_TITLE.test(row))) return null;                                          // M-4130: any shell card
  const filled = card.map((row, index) => ({ row, index })).filter(r => r.row.trim() !== "");
  if (filled.length < 2 || !/^[ \t]*Tool use[ \t]*$/.test(filled[0].row) || !/\(MCP\)[ \t]*$/.test(filled[1].row)) return null;
  const dashed = card.flatMap((row, index) => /^[ \t]*╌{8,}[ \t]*$/.test(row) ? [index] : []);
  const args = dashed.length >= 2 ? card.slice(dashed[0] + 1, dashed[1]).map(row => row.trim()).filter(Boolean) : [];
  // The note: the rows right above the question, with no blank row between (the description block above it ends with
  // "(ctrl+o to expand description)" or a `│` row, and a blank row).
  const noteRows: string[] = [];
  for (let i = card.length - 1; i >= 0 && card[i].trim() !== ""; i--) noteRows.unshift(card[i].trim());
  const isNote = noteRows.length > 0 && !noteRows.some(row => /^[│┃]|^\(ctrl\+o to expand|^About the |^╌/.test(row));
  // A wrapped URL is cut mid-word: join wrapped rows with a space only where the row above ends a word.
  const note = isNote ? noteRows.reduce((text, row) => text === "" ? row : (/\s$/.test(text) || /^https?:\/\/\S*$/.test(text.split(" ").pop()!) ? text + row : `${text} ${row}`), "") : null;
  // The footer is left out: its hint changes with the cursor ("Esc to cancel · Tab to amend" on option 1 only).
  // #4745 review P3: only the option rows' selector is blanked — a ❯ or › inside an argument or the note is the request.
  const body = rows.slice(top, footer).map((row, i) => (top + i > question ? row.replace(/^([ \t]*)[❯›]/, "$1 ") : row).trimEnd());
  return {
    tool: filled[1].row.trim(),
    note,
    args,
    rows: card,
    options,
    numbered,
    cursor: cursors.length === 1 ? cursors[0] : null,
    identity: `mcp-tool:${createHash("sha256").update(JSON.stringify(body)).digest("hex")}`,
  };
}
const claudeMcpToolPromptActive = (pane: string): boolean => claudeMcpToolPrompt(pane) !== null;

/**
 * #4748 review (F1–F3): every non-blank row of the card above the question is one the card shows or one it may leave out,
 * in this order, or there is no card: "Tool use"; the tool row; one clean pair of dashed rules around the arguments
 * (shown); the description block ("About the …", its `│` rows, "(ctrl+o to expand description)": the tool's own help,
 * left out); then, after a blank row, the note right above the question (shown), never clipped. Another row anywhere
 * (an argument outside the rules, a second dashed section, an extra paragraph), more or fewer than two rules, or a note
 * with `…`, `+N lines` or `ctrl+o` leaves the hold terminal-only. A tool with no arguments (no dashed block) has no
 * captured shape yet, so it has no card either.
 */
function claudeMcpToolCardRowsAccounted(card: string[]): boolean {
  const rows = card.map(row => row.trim());
  const filled = rows.map((row, index) => ({ row, index })).filter(r => r.row !== "");
  if (filled.length < 4 || filled[0].row !== "Tool use" || !/\(MCP\)$/.test(filled[1].row)) return false;
  const dashed = filled.filter(r => /^╌{8,}$/.test(r.row));
  if (dashed.length !== 2 || dashed[0] !== filled[2]) return false;
  // After the second rule: the description block, then (after a blank row) the note, then the question.
  let i = filled.indexOf(dashed[1]) + 1;
  if (i < filled.length && /^About the .+ Tool:$/.test(filled[i].row)) {
    i++;
    while (i < filled.length && /^[│┃]/.test(filled[i].row)) i++;
    if (i < filled.length && filled[i].row === "(ctrl+o to expand description)") i++;
  }
  const rest = filled.slice(i);
  if (rest.length === 0) return true;
  // The rest is the note: one run of rows, right above the question, after a blank row.
  const first = rest[0].index, last = rest[rest.length - 1].index;
  if (last !== rows.length - 1 || rows.slice(first, last + 1).some(row => row === "")) return false;
  if (first === 0 || rows[first - 1] !== "") return false;
  return !rest.some(r => /…|\+\d+ lines?\b|ctrl\+o/i.test(r.row));
}

/**
 * M-4095 part 2: the MCP tool permission card as a Needs-you / chat card, its own options as buttons (No / Yes, or the
 * numbered card's), keyed in by remote-card-answer.ts on a verified cursor. The question names the tool and its target:
 * the tool row, the call's arguments, the tool's own note, then "Do you want to proceed?".
 *
 * #2968: a person must approve the complete request. The card's identity hashes every row from its top rule to its last
 * option (cursor and footer aside), and the card is refused — the hold stays, answered at the terminal — when any part of
 * the request is not shown whole: a truncated tool row (`… (MCP)` on a narrow pane), an argument row clipped (`…`) or
 * folded (`+N lines`, `ctrl+o`), no cursor or more than one, control characters, or an oversized pane. Never an Esc
 * (`noSkip`); answered only by a signed-in person (`humanOnly`; in chat, fleet-admin authority: `webOnly`).
 */
export function claudeMcpToolCard(pane: string): RemoteQuestionCard | null {
  if (pane.length > SELECTION_REQUEST_MAX) return null;
  const prompt = claudeMcpToolPrompt(pane);
  if (!prompt || prompt.cursor === null) return null;
  const shown = [prompt.tool, ...prompt.args, prompt.note ?? "", ...prompt.options];
  if (shown.some(text => /[\x00-\x08\x0b-\x1f\x7f\x1b]/.test(text))) return null;
  if (/…[ \t]*\(MCP\)$/.test(prompt.tool) || !/ Tool: \(MCP\)$/.test(prompt.tool)) return null;
  if (prompt.args.some(row => /…[ \t]*$|^…|\+\d+ lines?\b|ctrl\+o/i.test(row))) return null;
  // M-4101: the numbered card's option 2 names the launch folder ("Yes, and don't ask again for … commands in <cwd>"), and
  // at 120 columns a folder longer than about 30 characters cuts it with "…". Only rows shown whole are offered: that row
  // is left out, and Yes (row 1) and No (row 3) keep their own screen rows. Any other cut option leaves no card.
  const cutRow2 = prompt.numbered && prompt.options.length === 3 && prompt.options[0] === "Yes" && prompt.options[2] === "No"
    && /^Yes, and don't ask again for .*…$/.test(prompt.options[1]!);
  if (prompt.options.some((option, index) => /…$/.test(option) && !(cutRow2 && index === 1))) return null;
  if (!claudeMcpToolCardRowsAccounted(prompt.rows)) return null;
  const question = [prompt.tool.replace(/ Tool: \(MCP\)$/, " (MCP)"), ...prompt.args, ...(prompt.note ? [prompt.note] : []), "Do you want to proceed?"].join("\n");
  const shownRows = prompt.options.flatMap((title, row) => cutRow2 && row === 1 ? [] : [{ title, row }]);
  return {
    kind: "question", approval: true, identity: prompt.identity, title: "Claude Code", question, page: "options",
    // `row` is the option's screen row (the cursor counts screen rows): with row 2 left out, No is button 2 on row 3.
    options: shownRows.map(({ title, row }, index) => ({ n: index + 1, title, recommended: false, description: null, ...(cutRow2 ? { row } : {}) })),
    freeText: false, cursor: prompt.cursor, typed: null, rowWidth: 0, noSkip: true, webOnly: true, humanOnly: true,
  };
}

/**
 * #4745 review P2: the dangerous-command menu is answered (Down, Enter → No) only on positive evidence that it is a shell
 * command's card: its top rule above the question, with "Bash command" (or "PowerShell command") as the card's first row,
 * and no MCP tool row in it. The two-row Yes/No footer alone is shared with other cards (an MCP tool's, whose header a
 * long argument list or a clipped capture can push out of sight): without that proof the menu is held for a person.
 */
export function claudeShellCommandCardProven(pane: string, expectedWidth?: number): boolean {
  const rows = claudeRows(pane);
  let question = -1;
  for (let i = rows.length - 1; i >= 0; i--) {
    if (/^[ \t]*Do you want to proceed\?[ \t]*$/.test(rows[i])) { question = i; break; }
  }
  if (question < 0) return false;
  let top = -1;
  for (let i = question - 1; i >= 0; i--) {
    if (/^[ \t]*─{20,}[ \t]*$/.test(rows[i])) { top = i; break; }
  }
  if (top < 0 || (expectedWidth !== undefined && rows[top].trim().length !== expectedWidth)) return false;
  const card = rows.slice(top + 1, question).filter(row => row.trim() !== "");
  // M-4130: the title as Claude builds it, a subagent's "· from the <name> agent" included (selection-card's SHELL_TITLE).
  return card.length > 0 && SHELL_TITLE.test(card[0])
    && !card.some(row => /^[ \t]*Tool use[ \t]*$/.test(row) || /\(MCP\)[ \t]*$/.test(row));
}
const dangerPromptCandidate = (pane: string): ClaudeDangerousCommandPromptState | null => {
  const state = claudeDangerousCommandPromptState(pane);
  return state.active && !claudeFileSendCardActive(pane) && !claudeMcpToolPromptActive(pane) ? state : null;
};
const dangerPromptOnYes = (pane: string): boolean => {
  const state = dangerPromptCandidate(pane);
  return state?.cursor === "yes" && claudeShellCommandCardProven(pane);
};
const dangerPromptOnNo = (pane: string): boolean => {
  const state = dangerPromptCandidate(pane);
  return state?.cursor === "no" && claudeShellCommandCardProven(pane);
};
/** An unknown cursor, or a menu not proven a shell command's card: held for a person, never a key. */
const dangerPromptUnknown = (pane: string): boolean => {
  const state = dangerPromptCandidate(pane);
  return state !== null && (state.cursor === "unknown" || !claudeShellCommandCardProven(pane));
};

/**
 * M-4433 (Prism #5165 P2): Claude's own danger warning, positively identified in its place on the current card — the card
 * from its top rule to the question: a shell card title, the command box between two dashed rules, then the `│` warning rows right
 * after the box. Only Claude's known wordings count: "Dangerous <op> operation …" (op: one lowercase word) and "… can't
 * rule out a dangerous removal". null: no such warning there (another card, a clipped one, any other text).
 */
export interface ClaudeDangerWarning { op: string | null }
export function claudeDangerWarning(pane: string): ClaudeDangerWarning | null {
  const rows = claudeRows(pane);
  let question = -1, top = -1;
  for (let i = rows.length - 1; i >= 0; i--) if (/^[ \t]*Do you want to proceed\?[ \t]*$/.test(rows[i]!)) { question = i; break; }
  for (let i = question - 1; i >= 0; i--) if (/^[ \t]*─{20,}[ \t]*$/.test(rows[i]!)) { top = i; break; }
  if (question < 0 || top < 0) return null;
  const card = rows.slice(top + 1, question);
  if (card.some(row => /^[ \t]*Tool use[ \t]*$/.test(row) || /\(MCP\)[ \t]*$/.test(row) || /^[ \t]*About the .+ Tool:[ \t]*$/.test(row))) return null;
  const dashed = (row: string) => /^[ \t]*╌{10,}[ \t]*$/.test(row);
  const open = card.findIndex(dashed), close = open >= 0 ? card.findIndex((row, i) => i > open && dashed(row)) : -1;
  if (open < 1 || close < 0) return null;
  // Prism #5165 P2: positive shell-title evidence — the card's first row is one of Claude's shell card titles (a new
  // suffix on it, as the report hint was, still counts; another title, or none, does not).
  const titleAt = card.findIndex(row => row.trim() !== "");
  if (titleAt < 0 || titleAt >= open || !/^[ \t]*(?:Bash command|PowerShell command|Run command|Run PowerShell command)\b/.test(card[titleAt]!)) return null;
  return dangerWarningAfterBox(card.slice(close + 1));
}

/** Right after the box: blank rows, then the `│` block, then only blank rows or the auto-block countdown up to the question. */
function dangerWarningAfterBox(after: string[]): ClaudeDangerWarning | null {
  let i = 0;
  while (i < after.length && after[i]!.trim() === "") i++;
  const block: string[] = [];
  while (i < after.length && /^[ \t]*│/.test(after[i]!)) block.push(after[i++]!.replace(/^[ \t]*│[ \t]?/, "").trim());
  // M-4945: a narrow pane wraps the countdown's fixed tail onto the next row (" up an unattended session", 2.1.353 at 80
  // columns, captured); that row belongs to the countdown only when the two rows together are exactly Claude's row.
  const rest = after.slice(i).filter(row => row.trim() !== "");
  const tailOk = (k: number) => k > 0 && AUTO_DENY_ROW_LIKE.test(rest[k - 1]!)
    && CLAUDE_AUTO_DENY_COUNTDOWN.test(`${rest[k - 1]!.trimEnd()} ${rest[k]!.trim()}`);
  if (!block.length || rest.some((row, k) => !AUTO_DENY_ROW_LIKE.test(row) && !tailOk(k))) return null;
  const text = block.join(" ");
  const named = /^Dangerous ([a-z]+) operation\b/.exec(text);
  if (named) return { op: named[1]! };
  return /\bcan't rule out a dangerous removal\b/.test(text) ? { op: null } : null;
}
/**
 * #5906: the same warning on a card too tall for the pane: its top rule and title are off the screen, so claudeDangerWarning
 * proves nothing. What is left still proves whose card it is: every row of the command box starts with `│`, so the bare dashed
 * rule that closes the box cannot come from the command, and only Claude writes between that rule and its question. null: a
 * top rule is on screen (the whole-card reader decides), an MCP row, any other text in the box, or no such warning.
 */
export function claudeClippedDangerWarning(pane: string): ClaudeDangerWarning | null {
  const rows = claudeRows(pane);
  let question = -1;
  for (let i = rows.length - 1; i >= 0; i--) if (/^[ \t]*Do you want to proceed\?[ \t]*$/.test(rows[i]!)) { question = i; break; }
  if (question < 0) return null;
  const card = rows.slice(0, question);
  if (card.some(row => /^[ \t]*─{20,}[ \t]*$/.test(row) || /^[ \t]*Tool use[ \t]*$/.test(row) || /\(MCP\)[ \t]*$/.test(row))) return null;
  const dashed = card.flatMap((row, i) => /^[ \t]*╌{10,}[ \t]*$/.test(row) ? [i] : []);
  if (dashed.length < 1 || dashed.length > 2) return null;              // the closing rule, and the opening one when it is still in view
  const close = dashed[dashed.length - 1]!, box = card.slice(dashed.length === 2 ? dashed[0]! + 1 : 0, close);
  if (!box.some(row => row.trim()) || box.some(row => row.trim() !== "" && !/^[ \t]*│/.test(row))) return null;
  return dangerWarningAfterBox(card.slice(close + 1));
}
const AUTO_DENY_ROW_LIKE = /^[ \t]*⚠[ \t]+Claude Code will automatically (?:deny|block) this request\b/;

/**
 * M-4433 (leader copy PASS 12-12; Prism #5165 P2, Fable): the notice to the main agent after AgEnD answered a dangerous-
 * command prompt No (or Esc). Code-owned words only, filled with positively recognised metadata: who ran it ("you", or
 * "your <type> subagent" when the card's title names a plain subagent type), and the kind of danger Claude flagged (a
 * known operation word, or "a removal it couldn't read safely"). Nothing the agent, the subagent or the command wrote is
 * copied: no description, no warning text, no command.
 */
const DANGER_NOTICE_OPS = new Set(["rm", "rmdir", "unlink", "mv", "cp", "chmod", "chown", "dd", "find", "truncate"]);
export function claudeDangerousBlockedNotice(pane: string): string {
  const rows = claudeRows(pane);
  let question = -1, top = -1;
  for (let i = rows.length - 1; i >= 0; i--) if (/^[ \t]*Do you want to proceed\?[ \t]*$/.test(rows[i]!)) { question = i; break; }
  for (let i = question - 1; i >= 0; i--) if (/^[ \t]*─{20,}[ \t]*$/.test(rows[i]!)) { top = i; break; }
  const card = question > 0 && top >= 0 ? rows.slice(top + 1, question) : [];
  const title = (card.find(row => row.trim() !== "") ?? "").replace(/[ \t]{2,}ctrl\+x r to report unwanted prompt[ \t]*$/, "");
  const shell = SHELL_TITLE.test(title);
  const agent = shell ? / · from the ([a-z][a-z0-9-]{0,30}) agent[ \t]*$/.exec(title) : null;
  const who = agent ? `your ${agent[1]} subagent` : shell && / · from /.test(title) ? "your subagent" : "you";
  const warning = claudeDangerWarning(pane);
  const flagged = !warning ? null : warning.op && DANGER_NOTICE_OPS.has(warning.op)
    ? `Claude Code flagged it as a dangerous \`${warning.op}\` operation.` : "Claude Code flagged it as a removal it couldn't read safely.";
  // Two lines, never more: a real Claude composer collapses a pasted notice of 4 lines to "[Pasted text #1 +3 lines]"
  // (2.1.345/2.1.346 captures, #5165), and the delivery's Enter is then rightly withheld: the notice would never be sent.
  return "[system:dangerous-command-blocked]\n" + [
    `AgEnD's safety guard refused a dangerous command from ${who}. The person did not decline it, and it did not run.`,
    ...(flagged ? [flagged] : []),
    "Do not retry it or rewrite it to get past the guard. Delete with literal paths in a separate command, move the files to the trash or recycle bin, or ask the person to run it themselves."].join(" ");
}

/** M-4433: the Esc fallback is for a dangerous-command prompt only — Claude's own danger warning, in its place (above). */
const dangerPromptUnreadable = (pane: string): boolean => dangerPromptUnknown(pane) && claudeDangerWarning(pane) !== null;

/**
 * #5906 (leader 12-24, decision e836a515 rule 2): a command so long that the top of its card is off the screen, with Claude's
 * own warning in its place under the command box: declined with Esc like the others, never approved.
 */
const dangerPromptClipped = (pane: string): boolean => dangerPromptUnknown(pane) && claudeClippedDangerWarning(pane) !== null;
/** #5906: why it was declined, for the person: Claude's kind of danger (a known operation word), never the command. */
function claudeClippedDeclinedReason(pane: string): string {
  const op = claudeClippedDangerWarning(pane)?.op;
  return op && DANGER_NOTICE_OPS.has(op) ? t("claude.danger.reason_op", op) : t("claude.danger.reason_removal");
}
/** #5906: the agent's notice for it. Whose command it was is off the screen with the title. Code-owned words, two lines (above). */
export function claudeClippedDangerNotice(pane: string): string {
  const op = claudeClippedDangerWarning(pane)?.op;
  const flagged = op && DANGER_NOTICE_OPS.has(op) ? `a dangerous \`${op}\` operation` : "a removal it couldn't read safely";
  return "[system:dangerous-command-blocked]\n"
    + `AgEnD's safety guard refused a long command from you or one of your subagents. The person did not decline it, and it did not run. Claude Code flagged it as ${flagged}. `
    + "Do not send it again as it is. Rewrite it as short, separate commands: write files with your file tools instead of a heredoc, and put any deletion in its own command with literal paths. If you can't, ask the person to run it.";
}

/**
 * Entries for one two-option confirm dialog (trust, Bypass Permissions): one per
 * known cursor position, plus a hold-only entry for an arrangement we cannot
 * navigate. All block delivery and own stdin.
 *
 * The answer is STEPWISE and state-driven, never a blind `Down, Enter`: with the
 * cursor on the declining row the only key sent is `Down`, and `Enter` is sent
 * only on a later poll that sees the cursor on the accepting row. Claude's
 * confirm dialog refuses input for a short window after it mounts (captured
 * live on 2.1.286: a Down painted-and-sent immediately is swallowed while an
 * Enter 200 ms later is accepted) — so a blind pair selected "No, exit" and the
 * CLI quit, in 3 of 4 trials. Each step is idempotent: a refused Down is simply
 * repeated, a refused Enter is repeated, and no state ever sends Enter on "No".
 */
/**
 * #2910 D4: a Claude dialog AgEnD holds for a person (a Bash permission, a trust / Bypass screen it did not recognise,
 * "Background work is running", "Switch model?"), as a card to answer from the dashboard of a web-only fleet.
 */
const claudeSelectionCard = (pane: string) => selectionCard(pane, "Claude Code");
/**
 * M-4414: a dangerous-command prompt held for a person whose choices cannot be read as a selection card (an unknown cursor,
 * a card not proven a shell command's) still gets its safe way out on Needs you — Cancel, which presses Esc, the prompt's own
 * "esc to cancel" (the command does not run) — instead of only "Open chat". The question is the prompt's own words (title
 * hint, rules and box edges dropped). Never Yes: a person who wants it run opens the chat.
 */
export function claudeDangerousCancelCard(pane: string): RemoteQuestionCard | null {
  // Prism #5165 P2: only a supported shell danger prompt — Claude's own warning in its place — never the shared footer alone.
  if (pane.length > SELECTION_REQUEST_MAX || !dangerPromptCandidate(pane)) return null;
  // #5906: or a card whose top is off the screen, with that same warning under its command box.
  const clipped = !claudeDangerWarning(pane) && claudeClippedDangerWarning(pane) !== null;
  if (!clipped && !claudeDangerWarning(pane)) return null;
  const rows = claudeRows(pane);
  let question = -1, top = -1;
  for (let i = rows.length - 1; i >= 0; i--) if (/^[ \t]*Do you want to proceed\?[ \t]*$/.test(rows[i]!)) { question = i; break; }
  for (let i = question - 1; i >= 0; i--) if (/^[ \t]*─{20,}[ \t]*$/.test(rows[i]!)) { top = i; break; }
  if (question < 0 || (top < 0 && !clipped)) return null;
  // The countdown ticks: with it in the text, every read would be another request.
  const body = rows.slice(top + 1, question + 1).filter(row => !AUTO_DENY_ROW_LIKE.test(row));
  if (body.some(row => /[\x00-\x08\x0b-\x1f\x7f\x1b]/.test(row))) return null;
  const paragraphs: string[] = [];
  let open = false;
  for (const raw of body) {
    if (/^[ \t]*[─╌]{10,}[ \t]*$/.test(raw)) { open = false; continue; }
    const text = raw.replace(/[ \t]{2,}ctrl\+x r to report unwanted prompt[ \t]*$/, "").replace(/^[ \t]*│[ \t]?/, "").trim();
    if (!text) { open = false; continue; }
    if (open) paragraphs[paragraphs.length - 1] += ` ${text}`; else paragraphs.push(text);
    open = true;
  }
  const text = paragraphs.join("\n");
  // A cut-off card shows the warning and the question only: the part of the command still in view reads as the whole one.
  const box = body.map(row => /^[ \t]*╌{10,}[ \t]*$/.test(row)).lastIndexOf(true);
  const question_ = !clipped ? text : [body.slice(box + 1).filter(row => /^[ \t]*│/.test(row)).map(row => row.replace(/^[ \t]*│[ \t]?/, "").trim()).join(" "),
    body[body.length - 1]!.trim()].join("\n");
  return {
    kind: "question", identity: `claude-dangerous-cancel\n${text}`, title: "Claude Code", question: question_, page: "options",
    options: [{ n: 1, title: t("claude.danger.no"), recommended: true, description: null, submitKey: "Escape" }],
    freeText: false, cursor: null, typed: null, rowWidth: 0, noSkip: true, webOnly: true, humanOnly: true,
  };
}

function claudeConfirmDialogEntries(
  pattern: RegExp,
  name: string,
  known: Array<{ isActive: (pane: string) => boolean; keys: string[]; what: string }>,
  unknown: (pane: string) => boolean,
): StartupDialog[] {
  return [
    ...known.map((k): StartupDialog => ({
      pattern,
      isActive: k.isActive,
      keys: k.keys,
      description: `${name} — ${k.what}`,
      blocksDelivery: true,
      inputBlocked: true,
    })),
    {
      pattern,
      isActive: unknown,
      keys: [],
      holdOnly: true,
      blocksDelivery: true,
      inputBlocked: true,
      remoteCard: claudeSelectionCard,
      description: `${name} (unrecognised cursor) — holding for a human, never auto-selecting`,
    },
  ];
}

const CLAUDE_TRUST_ENTRIES = [
  { isActive: trustOnDecline, keys: ["Down"], what: "move the cursor to the trusting answer" },
  { isActive: trustOnContinue, keys: ["Enter"], what: "continue without the folder's extra permissions" },
  { isActive: trustOnAccept, keys: ["Enter"], what: "confirm the trusting answer" },
];
const CLAUDE_BYPASS_ENTRIES = [
  { isActive: bypassOnDecline, keys: ["Down"], what: "move the cursor to 'Yes, I accept'" },
  { isActive: bypassOnAccept, keys: ["Enter"], what: "confirm 'Yes, I accept'" },
];

/** Startup budget for a resuming claude-code launch (fresh starts keep the default). */
export const CLAUDE_RESUME_STARTUP_BUDGET_MS = 60_000;

/** Pane-only detectors: construction performs no provider, config or session discovery. */
export class ClaudePaneDetectors {
  protected manualPermissions = false;
  protected additionalFolder?: RuntimeDialog;
  readonly binaryName = "claude";
  readonly replyCompletionGuard = true;
  /**
   * M-4238: where this instance's Claude profile-switch record is (claude-account-switch.ts); null where none is known
   * (a native pane's detectors), so the account question is only ever held there.
   */
  protected accountSwitchDir(): string | null { return null; }

  /**
   * Resuming needs the conversation back from the backend before anything
   * paints, so it needs more room than a fresh prompt — the same reason kiro
   * carries an override. Without one, claude-code used the 25s default (15s to
   * first output) and a cold start on a busy host missed it routinely.
   */
  getStartupBudgetMs(ctx: { resume: boolean }): number | undefined {
    return ctx.resume ? CLAUDE_RESUME_STARTUP_BUDGET_MS : undefined;
  }

  /**
   * `❯` is the input box, which Claude Code renders persistently — it is on screen
   * while the agent works, not only when it is waiting. So this marks "the TUI has
   * finished starting up", not "the agent is idle"; `getBusyPattern()` is what
   * separates those two. Startup dialogs are matched before this (see
   * getStartupDialogs) because `❯ 1. Resume from summary` would satisfy it.
   *
   * `ok\s*$` used to be the second alternative here and has been removed. `ok` is
   * what *AgEnD's own* statusline script prints (see writeStatusLineScript), so the
   * pattern was matching a line this file writes — permanently true, and true for
   * reasons that had nothing to do with the CLI's state.
   */
  signInScreenActive(pane: string): boolean {
    return claudeLoginScreenActive(pane);
  }

  getReadyPattern(): RegExp {
    return /❯/;
  }

  /**
   * #1169: a paste+Enter into a busy Claude Code is taken into Claude's own queue, so a delivery can be handed to it
   * instead of waiting for the turn to end — the path Codex's queue already uses. Verified live on 2.1.293 under the
   * production launch (tests/fixtures/claude-2.1.293-{busy-queued,busy-queued-long,long-busy-queued,tool-queued}):
   * - while it streams, the message moves above the spinner with `ctrl+x ctrl+s to send now` under it, the box shows
   *   "Press up to edit queued messages", and it is sent as the next turn once this one ends — the running turn is not
   *   interrupted, and it is sent exactly once, also when a second Enter follows;
   * - while a tool runs, it is taken at that tool's boundary into the same turn (the transcript's `queue-operation`
   *   remove + `queued_command` attachment), like Codex's "Messages to be submitted after next tool call".
   * Submission is proven on the box (readClaudeInputBox): our message_id in the queue block, or a queue the box did not
   * have before the paste (InputBox.queued: the queued placeholder in the box with the queue marker right above it).
   */
  supportsQueuedInput(): boolean {
    return true;
  }

  // Claude can name a session after its first message, including the receipt ID.
  // Mask titled frames even in scrollback, leaving the actual echo and draft intact.
  submissionEvidencePane(pane: string): string {
    const rows = claudeRows(pane);
    for (let i = 1; i < rows.length; i++) {
      if (!/^❯(?:[ \u00a0]|$)/.test(rows[i]!.trimEnd())) continue;
      const top = rows[i - 1]!.trimEnd();
      if (CLAUDE_BOX_TOP_RULE.test(top) || CLAUDE_FULL_TITLE.test(top)) rows[i - 1] = "─";
    }
    return rows.join("\n");
  }

  /**
   * M-5063 (gflow, 12-22): Claude paints a prompt suggestion in the empty box, faint, after a turn ends
   * (`❯\u00a0ESC[2m…ESC[0m`); a plain capture shows it as typed text. The pane leaves the box row's faint text out —
   * except the queued placeholder, which is the box's own reading of a queue it holds (#1169).
   */
  composerFaint(): ComposerFaint {
    return { frame: claudeInputBoxFrame, keep: (text: string) => text.trim() === CLAUDE_QUEUED_PLACEHOLDER };
  }

  promptBehindUnsentText(pane: string): boolean {
    return claudePromptBehindUnsentText(pane);
  }

  /** #1200: the live input box, read structurally (readClaudeInputBox). */
  readInputRow(pane: string): InputBox | null {
    return readClaudeInputBox(pane);
  }

  /**
   * The live spinner line, which is on screen only while generating. Captured from
   * running panes and their pipe-pane recordings:
   *
   *   working →  `✢ Accomplishing… (11m 26s · ↓ 38.0k tokens)`
   *   idle    →  `✻ Worked for 6m 49s`
   *
   * Both panes also showed `❯` and the `ok` statusline, which is why neither of
   * those can carry the distinction. The discriminator is the rotating glyph plus
   * Claude's one-word spinner label ending in an ellipsis. The completed line is
   * past tense with no ellipsis. The verb and glyph both rotate, so neither
   * specific value is matched.
   *
   * Claude Code 2.1.239 paints that line incrementally. For roughly the first
   * three seconds — and briefly during later repaints — capture-pane can see only
   * `* Nesting…` before `(3s · ↓ 9 tokens)` is appended. It also emits hyphenated
   * labels such as `Razzle-dazzling…` and `Sock-hopping…`. Requiring the elapsed
   * counter and a letters-only verb made both real shapes look idle. Since `❯`
   * remains visible throughout generation, a settled capture in either shape
   * retired Cancel and the progress bubble while the turn was still running.
   *
   * The animation cycles through six measured frames, including one plain ASCII
   * asterisk. The older leading class required a non-ASCII glyph, so sampling a
   * continuously working pane 50 times at 250ms produced:
   *
   *   ✻ 11/11   ✽ 10/10   ✢ 10/10   · 9/9   ✶ 4/4   * 0/6  ← U+002A never matched
   *
   * Since `❯` is always on screen (claude keeps its input box rendered), the ready
   * pattern is permanently true and this pattern is the only discriminator: one
   * asterisk frame meant "idle" while the CLI was generating, which is what
   * retired cancel buttons mid-turn. 12% of frames, so it hit some turns and not
   * others.
   *
   * Deliberately narrow, because the cost is asymmetric. Matching prose that
   * happens to sit on a *stable* pane would hold the instance in `working`
   * forever — no auto-pause, no cancel-button retirement, and eventually a bogus
   * hang alert. Therefore this accepts only Claude's six measured spinner glyphs,
   * exactly one word (optionally hyphenated), and the Unicode ellipsis. Markdown
   * prose such as `* bullet point…`, `- Something…`, and a completed
   * `✻ Worked for 6m 49s` remain rejected.
   *
   * The retry row is the other in-progress shape (#1101): while the API call is
   * being retried the spinner is replaced by `✻ <message> · Retrying in 14s ·
   * attempt 6/10` and its countdown re-renders every second, but a countdown
   * that stops redrawing (a long wait) left a settled capture reading idle, and
   * the error monitor's recovery gate saw "ready" on the first tick after the
   * row appeared. The suffix is Claude's own template, so it is matched whole.
   *
   * Note when this actually decides anything: while the CLI really is generating,
   * the elapsed counter ticks, the pane changes, and motion already reports
   * `working`. The veto only bites on a *frozen* pane whose last frame still shows
   * an in-progress spinner — which is exactly the hang this is meant to surface.
   */
  getBusyPattern(): RegExp {
    return new RegExp(`^[ \\t]*[✻✽✢·✶*][ \\t]+(?:\\p{L}+(?:-\\p{L}+)*…(?:[ \\t]+\\([^\\n]*)?|[^\\n]*?${CLAUDE_RETRY_SUFFIX}[ \\t]*$(?=${CLAUDE_LIVE_TAIL}))[ \\t]*$`, "mu");
  }

  /**
   * #2770 (ii): while background agents run, Claude repaints their session list under the box every second (each
   * agent's elapsed time and tokens), whether or not the main session is working. Only then is this pane one whose
   * motion proves nothing; without the list, motion keeps meaning work, as it always has.
   */
  periodicRedrawFrom(pane: string): boolean {
    return claudeSessionListRows(claudeRows(pane).map(row => row.trimEnd())) > 0;
  }

  /**
   * #2770 (ii): the main session is idle at its prompt while background agents run — the session list is on screen,
   * the box reads and holds no queue, and no spinner or retry row is live. False for anything else, so a working
   * main session (its spinner, a queue it holds) keeps the instance working. The daemon also holds it working while
   * the transcript shows a turn open.
   */
  isPeriodicRedrawIdlePane(pane: string): boolean {
    if (!this.periodicRedrawFrom(pane)) return false;
    const box = readClaudeInputBox(pane);
    return box !== null && box.queued !== true && !this.getBusyPattern().test(pane);
  }

  getErrorPatterns(): ErrorPattern[] {
    return [
      // #3441: only the CLI itself supplies the model requirement.
      { pattern: CLAUDE_MINIMUM_ERROR, type: "outdated_cli", action: "notify", skipCooldown: true, skipRecoveryWait: true,
        message: "Claude Code cannot run this model with its current version" },
      { pattern: /API Error: Rate limit/i, type: "rate_limit", action: "failover", message: "API rate limit reached" },
      // What 2.1.288 prints once it has given up on a 429 after its 10 retries
      // (#1101): `● API Error: Request rejected (429) · <the API's message>`;
      // 2.1.337 leads it with `∷` (CLAUDE_MESSAGE_MARK, M-4172).
      // Anchored to the final row — bullet, then the text — because the words
      // alone also appear inside an upstream message (a retry row quoting it)
      // and in any explanation of the error, and this one fails over.
      { pattern: new RegExp(`^[ \\t]*${CLAUDE_MESSAGE_MARK}[ \\t]+API Error: Request rejected \\(429\\)(?:[ \\t]+·|[ \\t]*$)`, "im"), type: "rate_limit", action: "failover", message: "API rate limit reached" },
      // pause (not just notify): an auth-expired CLI keeps accepting queued work
      // it can never answer. The pause is lifted by /login's post-success
      // restart, and the lifecycle double-checks with the token-free probe first.
      { pattern: /Login expired|Not logged in|Please run \/login/i, type: "auth_error", action: "pause", message: "Claude login expired — needs re-login (/login)" },
      // M-4238 (2.1.339): a message sent under another account than the conversation's own was not sent. A notice only:
      // the account dialog itself is held for a person (claudeAccountOwnerDialogActive).
      { pattern: CLAUDE_ACCOUNT_OWNER_NOT_SENT, type: "config_error", action: "notify",
        message: "Claude Code didn't send the message: this conversation belongs to another Claude account. Open the agent's View to choose which account to use.",
        notice: () => t("notice.claude_account_not_sent") },
      { pattern: /API Error: Authentication/i, type: "auth_error", action: "pause", message: "Authentication error" },
      // A bad /model choice previously failed silently (live-reported): the CLI
      // prints these and idles without answering. notify (not restart): the
      // session is healthy, only the model selection needs changing.
      {
        // Claude 2.1.250 emits `unrecognized_model` for an unknown ID and
        // `model_access` / the plan sentence when the ID exists but the
        // account is not entitled to it. Keep the prose alternatives narrow:
        // the error monitor also sees normal conversation in pane scrollback.
        pattern: /\[claude-code:(?:unrecognized_model|model_access)\]|There's an issue with the selected model|\bis not available on your [^\n]{0,80},\s*or ask your admin to enable this model/i,
        type: "model_error",
        action: "notify",
        message: "Selected Claude model unavailable — Claude Code may be using a fallback; use /model to choose another",
      },
      { pattern: /API Error: Overloaded/i, type: "rate_limit", action: "notify", message: "API overloaded" },
      // 2.1.288 words the exhausted 529 as `● API Error: Repeated 529 Overloaded
      // errors. The API is at capacity — this is usually temporary.` (#1101),
      // anchored to the final row for the same reason as the 429 above.
      { pattern: new RegExp(`^[ \\t]*${CLAUDE_MESSAGE_MARK}[ \\t]+API Error: Repeated 529 Overloaded errors\\.`, "im"), type: "rate_limit", action: "notify", message: "API overloaded" },
      // Claude Code is RETRYING, not stopped: `✻ 429 … · Retrying in 14s ·
      // attempt 6/10`. The status only appears from the third attempt, so a
      // blip that the first two retries clear never reaches this. Notify, never
      // fail over: the CLI is still working the same request, and a model switch
      // mid-retry would abandon it (#1101).
      {
        pattern: claudeRetryRow("429|5\\d\\d"),
        type: "rate_limit",
        action: "notify",
        message: "Claude API is rate limited or overloaded — Claude Code is retrying",
        formatMessage: match => `Claude API returned ${match[1]} — Claude Code is retrying automatically (attempt ${match[2]}/${match[3]})`,
        // Retrying is not an incident to recover from. With the recovery gate
        // armed, the first tick after the row disappears would re-baseline every
        // pattern — including the exhausted turn's own final line below — and
        // that line (the failover trigger) would never be seen as new.
        skipRecoveryWait: true,
        // The turn is still running: its Cancel button stays.
        inProgress: true,
      },
      // A credentials failure that is still being retried. Not an auth_error: an
      // auth_error pauses the instance (the invariant above, for a CLI that can
      // no longer answer), and this one may still recover — a notice only.
      {
        pattern: claudeRetryRow("401|403"),
        type: "config_error",
        action: "notify",
        message: "Claude API rejected the credentials — Claude Code is retrying",
        formatMessage: match => `Claude API returned ${match[1]} — Claude Code is retrying (attempt ${match[2]}/${match[3]}); check the credentials`,
        skipRecoveryWait: true,
        inProgress: true,
      },
      // What the same 401 ends as when the key is the configured one (an env
      // key or apiKeyHelper, not a login): `⎿ Invalid API key · Fix external
      // API key`, the gap after ⎿ being a no-break space. The probe cannot judge
      // a configured key (`claude auth status` reports it as logged in), so this
      // is not an auth_error — it would be dropped as "valid" — but a
      // configuration fault only the operator can fix. The OAuth wording
      // (`Invalid API key · Please run /login`) is covered by the /login pattern
      // above.
      {
        pattern: /^[ \t]*(?:⎿[ \t\u00a0]+)?Invalid (?:API key|auth token)[ \t]·[ \t]Fix external (?:API key|auth token)[ \t]*$/im,
        type: "config_error",
        action: "notify",
        message: "Claude rejected the configured API key or auth token (401) — fix ANTHROPIC_API_KEY / apiKeyHelper, every turn fails until then",
      },
      // #2834: Claude's usage-limit pause ("Usage limit reached · continuing automatically …", #816) and an exhausted
      // credit balance are no longer read from the pane — quoted text paused agents. The daemon takes both from Claude's
      // own transcript records (the `informational` system note and the `billing_error` API error).
    ];
  }

  // The tables are also read without an instance (`getStartupDialogs.call(null)` in the tests and the native pane's
  // parity reader): the launch scope is then unknown, read as false (`this?.`), never a throw.
  getStartupDialogs(): StartupDialog[] {
    return [
      ...(this?.additionalFolder ? [this.additionalFolder] : []),
      // A corrupt claude.json shows a modal whose only options are "1. Exit and
      // fix manually" / "2. Reset with default configuration" (captured live on
      // 2.1.250). Neither is dismissable in a useful direction: Enter exits
      // (crash loop), reset wipes the user's config. The modal's ❯ selector
      // would satisfy the ready pattern, so without this entry the instance
      // reports ready and queued messages get typed into the modal. Must stay
      // FIRST so no dismiss pattern grabs the pane before it.
      {
        pattern: /Configuration error[\s\S]{0,800}?contains invalid JSON/,
        keys: [],
        description: "Claude corrupt-config modal — not dismissable, reporting config_error",
        fatal: { type: "config_error", action: "pause", message: "claude.json is corrupt — Claude Code cannot start. Fix or remove the file (Claude backs the corrupt copy up under <config>/backups/), then wake the instance." },
      },
      // Session resume prompt must be checked BEFORE ready pattern, because ❯ in
      // "❯ 1. Resume from summary" would falsely match the ready pattern /❯/.
      // Only when the cursor is verifiably on option 1 ("❯ 1. Resume from
      // summary (recommended)") do we know that Down+Enter lands on "Resume
      // full session as-is". Any other shape is held by the guard below.
      { pattern: CLAUDE_RESUME_PROMPT_DEFAULT, isActive: resumeDefaultActive, keys: ["Down", "Enter"], parkedAdvice: "claude-resume", description: "Claude session resume prompt — select 'Resume full session as-is'", blocksDelivery: true },
      // The same prompt in a shape we do not know how to navigate (cursor
      // elsewhere, wording changed, options reordered): recognised by its
      // two-option menu structure, never answered — a blind Enter would take
      // the default and drop the full context. Hold the pane, report for a human.
      { pattern: CLAUDE_RESUME_PROMPT_MENU, isActive: resumeMenuActive, keys: [], holdOnly: true, blocksDelivery: true, parkedAdvice: "claude-resume", description: "Claude session resume prompt (unrecognised variant) — holding for a human, never auto-selecting" },
      // 2.1.295's cold-cache resume prompt on a resumed launch: Escape (the dialog's own "resume") keeps the context.
      { pattern: COLD_RESUME_TITLE_ANY, isActive: coldResumeExact, keys: ["Escape"], description: COLD_RESUME_DESCRIPTION, blocksDelivery: true, inputBlocked: true, verifyAfterKeys: true, autoResolutionKey: "claude-cold-resume-prompt", retrySafe: COLD_RESUME_RETRY },
      { pattern: COLD_RESUME_TITLE_ANY, isActive: coldResumeUnknown, keys: [], holdOnly: true, blocksDelivery: true, description: COLD_RESUME_HOLD_DESCRIPTION },
      // First-run onboarding. The theme picker's `❯ ✔ Dark mode` satisfies the
      // ready pattern, so without these entries a first launch was declared
      // ready while sitting in the picker (#1074). Sign-in screens are NOT here:
      // no key answers them — the daemon reports them as an auth incident
      // (LOGIN_FLOWS loginScreenActive).
      { pattern: /Choose the text style that looks best with your terminal/, isActive: claudeThemePickerActive, keys: ["Enter"], description: "Claude onboarding theme picker — accept the highlighted theme" },
      { pattern: /Press Enter to continue/, isActive: claudeSecurityNotesActive, keys: ["Enter"], description: "Claude onboarding security notes — continue" },
      { pattern: /Use Claude Code's terminal setup\?/, isActive: claudeTerminalSetupActive, keys: ["Escape"], description: "Claude onboarding terminal-setup offer — skip" },
      // M-4101: 2.1.334's auto-mode nudge in manual mode (its `❯` passed for ready): "No, keep manual mode".
      ...CLAUDE_AUTO_MODE_NUDGE_ENTRIES,
      // The Bypass Permissions warning has the same `❯ No, exit` / Yes shape as
      // the trust dialog (cursor on the exiting option). Own entries, ahead of the
      // trust pattern below, so it is named for what it is and a cursor that is
      // not on "No, exit" is never blindly navigated.
      ...claudeConfirmDialogEntries(CLAUDE_BYPASS_DIALOG_PATTERN, "Claude Bypass Permissions warning", CLAUDE_BYPASS_ENTRIES, bypassUnknown),
      ...claudeConfirmDialogEntries(CLAUDE_TRUST_DIALOG_PATTERN, "Claude workspace trust dialog", CLAUDE_TRUST_ENTRIES, trustUnknown),
      // No loose trust/accept fallbacks: a bare /No, exit/ or /I trust/ cannot tell
      // a live dialog from a quote, and sends a key without seeing the cursor — a
      // blind Enter on "No, exit" quits the CLI. Whatever the strict entries above
      // do not recognise is held for a human instead.
      { pattern: CLAUDE_CONFIRM_IDENTITY_PATTERN, isActive: claudeUnrecognisedConfirmActive, keys: [], holdOnly: true, blocksDelivery: true, description: "Claude trust/Bypass Permissions screen (unrecognised shape) — holding for a human, never auto-selecting" },
      // M-4238: a resume after a profile switch shows the account question at once, before the prompt (captured on 2.1.339).
      ...claudeAccountCopyEntries(() => this?.accountSwitchDir() ?? null, this ?? undefined),
      { pattern: CLAUDE_ACCOUNT_OWNER_PATTERN, isActive: claudeAccountOwnerDialogActive, keys: [], holdOnly: true, blocksDelivery: true, inputBlocked: true,
        parkedAdvice: "claude-account-owner", remoteCard: claudeAccountOwnerCard,
        description: "Claude account dialog: this session belongs to another account" },
      { pattern: /Resume Session/i, keys: ["Escape"], description: "Claude resume session picker — start fresh" },
    ];
  }

  /** M-5354: when AgEnD last typed the rating question's 0 (performance.now()), and whether one was left in the box. */
  private readonly surveyDigit: { at: number | null; left: boolean } = { at: null, left: false };
  /** A new launch: nothing typed yet. */
  protected resetSurveyDigit(): void { Object.assign(this.surveyDigit, { at: null, left: false }); }

  getRuntimeDialogs(): RuntimeDialog[] {
    // The table is also read on no instance (M-4094): that copy then keeps its own state.
    const survey: { at: number | null; left: boolean } = (this as ClaudePaneDetectors | null)?.surveyDigit ?? { at: null, left: false };
    return [
      ...(this?.additionalFolder ? [this.additionalFolder] : []),
      ...(this?.manualPermissions === true ? [claudeFilePermission] : []),
      {
        // M-5340 (dialog rule 3). Not blocksDelivery: a message goes in past this question, and always has.
        pattern: CLAUDE_SURVEY_TITLE,
        isActive: pane => !survey.left && claudeSurveyActive(pane),
        keys: ["0"],
        literalKeys: true,
        onAnswered: () => { survey.at = performance.now(); },
        description: "Claude session rating question — dismiss",
      },
      {
        // M-5354: the question only looked real, so AgEnD's 0 landed in the box, where it would hold every message back
        // (AgEnD writes onto no text it can't prove is its own). Answered, the real question is gone; here its two lines
        // still stand above a box that holds exactly that 0. One Backspace, once: no other 0 is typed in this launch, or
        // the same lines would get one again.
        pattern: CLAUDE_SURVEY_TITLE,
        isActive: pane => survey.at !== null && performance.now() - survey.at < CLAUDE_SURVEY_LEFTOVER_MS
          && claudeSurveyLinesAbove(pane, "0") !== null,
        keys: ["BSpace"],
        onAnswered: () => { survey.at = null; survey.left = true; },
        description: "Claude rating question's leftover 0 — remove",
      },
      {
        // Claude Code shows a session resume prompt when session is old/large —
        // sometimes only after loading the session, i.e. after the startup scan
        // has already moved on, which is why it is in the runtime table too.
        // Default cursor is on summary; move down to preserve the full context.
        pattern: CLAUDE_RESUME_PROMPT_DEFAULT,
        isActive: resumeDefaultActive,
        keys: ["Down", "Enter"],
        parkedAdvice: "claude-resume",
        description: "Claude session resume prompt — select 'Resume full session as-is'",
        blocksDelivery: true,
      },
      // Same variant guard as getStartupDialogs: recognise, hold, report — never Enter.
      {
        pattern: CLAUDE_RESUME_PROMPT_MENU,
        isActive: resumeMenuActive,
        keys: [],
        holdOnly: true,
        blocksDelivery: true,
        parkedAdvice: "claude-resume",
        description: "Claude session resume prompt (unrecognised variant) — holding for a human, never auto-selecting",
      },
      // 2.1.295's cold-cache resume prompt: on a resume that loads late, and — the case that matters for a fleet — by a
      // timer while an instance sits idle with a cold cache (see claudeColdResumePromptState). Escape keeps the context.
      {
        pattern: COLD_RESUME_TITLE_ANY,
        isActive: coldResumeExact,
        keys: ["Escape"],
        description: COLD_RESUME_DESCRIPTION,
        blocksDelivery: true,
        inputBlocked: true,
        verifyAfterKeys: true,
        autoResolutionKey: "claude-cold-resume-prompt",
        retrySafe: COLD_RESUME_RETRY,
      },
      {
        pattern: COLD_RESUME_TITLE_ANY,
        isActive: coldResumeUnknown,
        keys: [],
        holdOnly: true,
        blocksDelivery: true,
        inputBlocked: true,
        description: COLD_RESUME_HOLD_DESCRIPTION,
      },
      // M-2296: the 2.1.317 connector file-send card — ahead of the dangerous-command entries, whose two-option
      // shape it can share: it is never auto-answered (not even "No", which would tell the agent its call was a
      // dangerous command) and never takes a delivery's keys.
      {
        pattern: CLAUDE_FILE_SEND_PATTERN,
        isActive: claudeFileSendCardActive,
        requestIdentity: pane => claudeSelectionCard(pane)?.identity ?? null,
        interactionKind: "permission",
        keys: [],
        holdOnly: true,
        blocksDelivery: true,
        inputBlocked: true,
        remoteCard: claudeSelectionCard,
        description: "Claude connector file-send approval — waiting for a human choice, never auto-approving",
      },
      // M-4720: an MCP server's sign-in modal during a tool call (2.1.349+). Held for a person, never answered: Enter would
      // sign in (a browser on the fleet's host), and declining fails the agent's tool call. Needs you lists it with the
      // M-4600 connector sign-in item (the daemon reads the server from claudeMcpSigninServer).
      {
        pattern: CLAUDE_MCP_SIGNIN_PATTERN,
        isActive: claudeMcpSigninActive,
        requestIdentity: pane => claudeMcpSignin(pane)?.identity ?? null,
        keys: [],
        holdOnly: true,
        blocksDelivery: true,
        inputBlocked: true,
        parkedAdvice: "claude-mcp-signin",
        remoteCard: claudeMcpSigninSkipCard,
        description: "Claude MCP server sign-in — waiting for a person, never answered by AgEnD",
      },
      // M-4095: an MCP tool's permission card, numbered or not — ahead of the dangerous-command entries, whose two-row
      // shape its narrow numbered form shares (Down, Enter there refused the tool call). Never answered by AgEnD; a person
      // answers on its card (claudeMcpToolCard), keyed in on a verified cursor.
      {
        pattern: CLAUDE_MCP_TOOL_PROMPT_PATTERN,
        isActive: claudeMcpToolPromptActive,
        requestIdentity: pane => claudeMcpToolPrompt(pane)?.identity ?? null,
        interactionKind: "permission",
        keys: [],
        holdOnly: true,
        blocksDelivery: true,
        inputBlocked: true,
        remoteCard: claudeMcpToolCard,
        description: "Claude MCP tool permission — waiting for a person, never auto-answered",
      },
      // Claude's shell-command safety menu is the one runtime prompt AgEnD is
      // allowed to answer automatically. Keep cursor-known entries ahead of
      // the hold-only guard; unknown shapes are always held for a human.
      {
        pattern: CLAUDE_DANGEROUS_COMMAND_PROMPT,
        isActive: dangerPromptOnYes,
        requestIdentity: claudeCommandRequestIdentity,
        interactionKind: "dangerous_command",
        // Prism #5165 P1: navigation only. A tmux write proves the key was sent, not that Claude moved the cursor; an Enter
        // after an ignored Down would submit Yes. Enter comes from the entry below, on a later poll whose fresh capture shows
        // the cursor on No of this same request. No claim (no verifyAfterKeys): a Down Claude ignored is tried again.
        keys: ["Down"],
        description: "Claude dangerous-command prompt — select No",
        blocksDelivery: true,
        inputBlocked: true,
        autoResolutionKey: "claude-dangerous-command-yes",
        // M-4130: AgEnD answers it itself, so it is nobody's interaction while it does (#2844): no Needs-you item, badge or
        // notification for the second or two before the No lands. Still on screen after the grace, or its keys reported
        // ignored, it is a person's again. The hold-only entry below (unknown cursor, unproven card) is a person's at once.
        answeredByAgend: true,
      },
      {
        pattern: CLAUDE_DANGEROUS_COMMAND_PROMPT,
        isActive: dangerPromptOnNo,
        requestIdentity: claudeCommandRequestIdentity,
        interactionKind: "dangerous_command",
        keys: ["Enter"],
        description: "Claude dangerous-command prompt — confirm No",
        blocksDelivery: true,
        inputBlocked: true,
        verifyAfterKeys: true,
        postDismissNotice: { text: CLAUDE_DANGEROUS_COMMAND_BLOCKED_NOTICE, label: "dangerous-command-blocked", retryAfterDismissal: true, build: claudeDangerousBlockedNotice, completeRequest: claudeDangerCompleteRequest },
        autoResolutionKey: "claude-dangerous-command-no",
        // Prism #5165 P1: Enter now comes alone, on its own poll; Claude can drop an Enter that lands as it repaints (2.1.306,
        // 2.1.314). Every meaning of Enter on this exact screen (the cursor on No) declines, so it may be sent again.
        retrySafe: { max: 3, afterMs: 4_000 },
        // M-4130: AgEnD answers it itself, so it is nobody's interaction while it does (#2844): no Needs-you item, badge or
        // notification for the second or two before the No lands. Still on screen after the grace, or its keys reported
        // ignored, it is a person's again. The hold-only entry below (unknown cursor, unproven card) is a person's at once.
        answeredByAgend: true,
      },
      // M-4433 (user rule: a dangerous command is always answered No by AgEnD, and the main agent is told): a danger prompt
      // (its own "Dangerous … operation" warning on screen) whose choices cannot be read (an unknown cursor, a card not
      // proven a shell command's) is cancelled with its own Esc
      // ("esc to cancel": the command does not run) — never Yes, never a cursor walk — once, on the poll that sees it (every
      // 5 s), and the agent gets the same blocked notice. Still on screen after that (the key ignored), the hold below
      // describes it, with Cancel on Needs you.
      {
        pattern: CLAUDE_DANGEROUS_COMMAND_PROMPT,
        isActive: dangerPromptUnreadable,
        requestIdentity: claudeCommandRequestIdentity,
        interactionKind: "dangerous_command",
        keys: ["Escape"],
        description: "Claude dangerous-command prompt (choices not readable) — cancel with Esc, never Yes",
        blocksDelivery: true,
        inputBlocked: true,
        verifyAfterKeys: true,
        postDismissNotice: { text: CLAUDE_DANGEROUS_COMMAND_BLOCKED_NOTICE, label: "dangerous-command-blocked", retryAfterDismissal: true, build: claudeDangerousBlockedNotice, completeRequest: claudeDangerCompleteRequest },
        autoResolutionKey: "claude-dangerous-command-unread",
        retrySafe: { max: 3, afterMs: 4_000 },                 // Esc on this prompt only ever cancels it
        answeredByAgend: true,
      },
      // #5906: the same for a command so long that its card's title is off the screen; the person is told too, since a long
      // command is often one that deletes nothing. Its request is all that is still in view (the title is what usually names it).
      {
        pattern: CLAUDE_DANGEROUS_COMMAND_PROMPT,
        isActive: dangerPromptClipped,
        requestIdentity: pane => claudeDangerousCancelCard(pane)?.identity ?? claudeCommandRequestIdentity(pane),
        interactionKind: "dangerous_command",
        keys: ["Escape"],
        description: "Claude dangerous-command prompt (too long to show in full) — cancel with Esc, never Yes",
        blocksDelivery: true,
        inputBlocked: true,
        verifyAfterKeys: true,
        postDismissNotice: { text: CLAUDE_DANGEROUS_COMMAND_BLOCKED_NOTICE, label: "dangerous-command-blocked", retryAfterDismissal: true, build: claudeClippedDangerNotice },
        declinedReason: claudeClippedDeclinedReason,
        autoResolutionKey: "claude-dangerous-command-clipped",
        retrySafe: { max: 3, afterMs: 4_000 },                 // Esc on this prompt only ever cancels it
        answeredByAgend: true,
      },
      {
        pattern: CLAUDE_DANGEROUS_COMMAND_PROMPT,
        isActive: dangerPromptUnknown,
        requestIdentity: claudeCommandRequestIdentity,
        interactionKind: "dangerous_command",
        keys: [],
        holdOnly: true,
        blocksDelivery: true,
        inputBlocked: true,
        description: "Claude dangerous-command prompt (unknown cursor, or not proven a shell command's card) — holding for a human, never auto-selecting",
        autoResolutionKey: "claude-dangerous-command",
        // M-4130: a held card offers its own options to a person (the whole command shown, keyed on a verified cursor,
        // never an Esc), as every other Claude hold does; before, Needs you showed only "Open chat".
        // M-4414: when its options cannot be read, Cancel (Esc) at least — never only "Open chat".
        remoteCard: (pane: string) => claudeSelectionCard(pane) ?? claudeDangerousCancelCard(pane),
      },
      {
        // #1217: never answered here. A delivery's Enter would pick "Exit and
        // stop tasks"; the stop flow answers it (Escape, then SIGTERM).
        pattern: CLAUDE_BACKGROUND_WORK_EXIT,
        isActive: claudeBackgroundWorkExitActive,
        keys: [],
        holdOnly: true,
        blocksDelivery: true,
        inputBlocked: true,
        remoteCard: claudeSelectionCard,
        description: "Claude \"Background work is running\" exit prompt — holding, never answering with Enter",
      },
      {
        pattern: CLAUDE_DANGEROUS_COMMAND_PROMPT,
        isActive: claudeBashPermissionActive,
        requestIdentity: pane => claudeSelectionCard(pane)?.identity ?? null,
        interactionKind: "permission",
        keys: [],
        holdOnly: true,
        blocksDelivery: true,
        inputBlocked: true,
        remoteCard: claudeSelectionCard,
        description: "Claude Bash permission — waiting for a human choice, never auto-approving",
      },
      // Trust and Bypass Permissions are STARTUP dialogs, but on a first run
      // they come after theme → login → security — long after the 30s startup
      // scan has given up — so they must be answerable here too (#1074). Every
      // entry is bottom-anchored (see claudeChoiceDialogState): a transcript
      // quoting the screen never receives keys; answered stepwise (see
      // claudeConfirmDialogEntries).
      ...claudeConfirmDialogEntries(CLAUDE_TRUST_DIALOG_PATTERN, "Claude workspace trust dialog", CLAUDE_TRUST_ENTRIES, trustUnknown),
      ...claudeConfirmDialogEntries(CLAUDE_BYPASS_DIALOG_PATTERN, "Claude Bypass Permissions warning", CLAUDE_BYPASS_ENTRIES, bypassUnknown),
      // M-4101: the auto-mode nudge can come after the startup scan ended too (same answers); the Auto-mode gateway
      // screen comes at a tool call. Never answered: every key there changes how actions are approved.
      ...CLAUDE_AUTO_MODE_NUDGE_ENTRIES,
      { pattern: CLAUDE_AUTO_MODE_GATEWAY_PATTERN, isActive: claudeAutoModeGatewayActive, keys: [], holdOnly: true, blocksDelivery: true, inputBlocked: true,
        description: "Claude Auto mode can't check actions (gateway) — waiting for a person, never auto-answered" },
      // M-4238: 2.1.339's account question (this conversation belongs to another account). Answered only after AgEnD's own
      // profile switch, to the account it switched to; otherwise held: its default row and Esc both exit Claude Code.
      ...claudeAccountCopyEntries(() => this?.accountSwitchDir() ?? null, this ?? undefined),
      { pattern: CLAUDE_ACCOUNT_OWNER_PATTERN, isActive: claudeAccountOwnerDialogActive, keys: [], holdOnly: true, blocksDelivery: true, inputBlocked: true,
        parkedAdvice: "claude-account-owner", remoteCard: claudeAccountOwnerCard,
        description: "Claude account dialog: this session belongs to another account" },
      // M-4111: 2.1.335's classifier-billing notice at a checked tool call. A person answers it from the card's buttons.
      { pattern: CLAUDE_CLASSIFIER_BILLING_PATTERN, isActive: claudeClassifierBillingActive, keys: [], holdOnly: true, blocksDelivery: true, inputBlocked: true,
        remoteCard: claudeClassifierBillingCard,
        description: "Claude Auto mode classifier-billing notice — waiting for a person, never auto-answered" },
      { pattern: CLAUDE_CONFIRM_IDENTITY_PATTERN, isActive: claudeUnrecognisedConfirmActive, keys: [], holdOnly: true, blocksDelivery: true, inputBlocked: true, remoteCard: claudeSelectionCard, description: "Claude trust/Bypass Permissions screen (unrecognised shape) — holding for a human, never auto-selecting" },
      // The sign-in screen can arrive after the startup scan ended too (theme →
      // login on a first run). No key answers it: hold delivery; the daemon's
      // runtime monitor reports the auth incident (LOGIN_FLOWS loginScreenActive).
      { pattern: /Select login method:|Paste code here if prompted/, isActive: claudeLoginScreenActive, keys: [], holdOnly: true, blocksDelivery: true, description: "Claude sign-in screen — waiting for a human login, never auto-selecting" },
      // A first run can also reach these after the startup scan ended (slow
      // preflight, cold start). Both are harmless to answer.
      { pattern: /Choose the text style that looks best with your terminal/, isActive: claudeThemePickerActive, keys: ["Enter"], description: "Claude onboarding theme picker — accept the highlighted theme", blocksDelivery: true, verifyAfterKeys: true, autoResolutionKey: "claude-onboarding-theme" },
      { pattern: /Press Enter to continue/, isActive: claudeSecurityNotesActive, keys: ["Enter"], description: "Claude onboarding security notes — continue", blocksDelivery: true, verifyAfterKeys: true, autoResolutionKey: "claude-onboarding-security" },
      { pattern: /Use Claude Code's terminal setup\?/, isActive: claudeTerminalSetupActive, keys: ["Escape"], description: "Claude onboarding terminal-setup offer — skip", blocksDelivery: true, verifyAfterKeys: true, autoResolutionKey: "claude-onboarding-terminal-setup" },
      // M-3757 (2.1.332): the usage-credits prompt before a turn on a credits-billed model (Fable on Pro/Team plans). Its
      // focus starts on "Switch to <default> and continue", so a delivery's Enter would change the model; AgEnD never
      // answers it. Held, and a person chooses on the Needs-you card (switch, credits, or the dialog's other choice).
      {
        pattern: /usage credits|You've reached your Fable limit/,
        isActive: pane => claudeUsageCreditsPrompt(pane) !== null,
        requestIdentity: pane => claudeUsageCreditsPrompt(pane)?.card.identity ?? null,
        interactionKind: "dialog",
        keys: [],
        holdOnly: true,
        blocksDelivery: true,
        inputBlocked: true,
        humanOnly: true,
        remoteCard: pane => claudeUsageCreditsPrompt(pane)?.card ?? null,
        description: "Claude usage-credits prompt (switch the model or spend usage credits) — waiting for a person, never auto-answered",
      },
      // #1690: the model/effort switch confirmation. Held for every delivery while it is up (its default cursor is Yes:
      // a stray Enter would confirm it) and never answered by the scanner — AgEnD's own /model answers it on a verified
      // cursor (Daemon.answerOwnSwitchDialog); one AgEnD did not ask for is parked for a human.
      {
        pattern: /Switch model\?|Change effort level\?/,
        isActive: switchDialogActive,
        keys: [],
        holdOnly: true,
        blocksDelivery: true,
        remoteCard: claudeSelectionCard,
        description: "Claude model/effort switch confirmation (\u201cSwitch model?\u201d) — not asked for by AgEnD, or its answer did not take",
      },
    ];
  }

  getQuitCommand(): string { return "/exit"; }

  getCompactCommand(): string { return "/compact"; }
  getClearCommand(): string { return "/clear"; }

  getCancelKey(): string { return "Escape"; }
}

export class ClaudeCodeBackend extends ClaudePaneDetectors implements CliBackend {
  override getErrorPatterns():ErrorPattern[]{
    const patterns=super.getErrorPatterns();
    return this.managedLaunch?patterns.map(pattern=>pattern.message.includes("ANTHROPIC_API_KEY / apiKeyHelper")?{...pattern,message:t("login.managed_credentials")}:pattern):patterns;
  }

  private binaryPath: string;
  private classicVersion: string | null = null;
  private classicPreparedBinaryStamp: string | null = null;
  private classicBinaryStamp(): string | null {
    try {
      const path = realpathSync(this.binaryPath), s = statSync(path);
      return JSON.stringify([path, s.dev, s.ino, s.size, s.mtimeMs, s.ctimeMs]);
    } catch { return null; }
  }
  private classicGuardLaunch: ClassicGuardLaunch | undefined;
  private classicGuardPending: ContactGuardStatus = { state: "restart-required", backend: "claude-code", reason: "load-not-verified" };
  async prepareLaunch(config?: CliBackendConfig): Promise<void> {
    if (!config?.classicRestriction) return;
    this.classicGuardLaunch = undefined;
    this.classicVersion = null;
    this.classicPreparedBinaryStamp = null;
    const before = this.classicBinaryStamp();
    // Static metadata only: a guard probe must never start a CLI or contact an account.
    const version = await staticBackendVersion("claude-code", this.binaryPath);
    if (before && before === this.classicBinaryStamp()) { this.classicVersion = version; this.classicPreparedBinaryStamp = before; }
  }
  classicNativeGuard(plan: ClassicRestrictedPlan): ContactGuardStatus {
    const binaryCurrent = !!this.classicPreparedBinaryStamp && this.classicPreparedBinaryStamp === this.classicBinaryStamp();
    if (this.classicGuardLaunch && !binaryCurrent)
      return { state: "failed", backend: "claude-code", reason: "binary-changed" };
    const status = this.classicGuardLaunch ? classicGuardStatus(this.classicGuardLaunch, plan) : this.classicGuardPending;
    return binaryCurrent && this.classicVersion ? { ...status, version: this.classicVersion } : status;
  }
  private managedLaunch?: ManagedClaudeLaunch;
  private observationLaunchId = randomUUID();
  private observationStartedAt = Date.now();
  private observationModel: string | undefined;
  modelObservationLaunch() { return { id: this.observationLaunchId, startedAt: this.observationStartedAt, model: this.observationModel }; }
  credentialObservationLaunch(){return this.managedLaunch&&this.managedLaunch.binding.kind!=="subscription"?{launch:this.modelObservationLaunch(),binding:this.managedLaunch.binding,sourceCurrent:()=>this.managedLaunch?.sourceCurrent()===true}:null;}


  private namedResume?: { projects: string; source: string; name: string; launch: string };

  /** Bind before the final key. Only a confirmed account copy can activate this checkpoint. */
  prepareCopyTitle(): (() => "waiting" | "watch" | "stop") | undefined {
    const named = this.namedResume;
    if (!named || named.launch !== this.observationLaunchId) return;
    const { projects, source, name, launch } = named;
    const before = readStatusLine(this.instanceDir);
    if (before?.launch === launch && before.id !== source) return;
    const start = Date.now();
    let pinnedId: string | undefined;
    let pending: { dev: number; ino: number; size: number } | undefined;
    let copy: { id: string; dev: number; ino: number; size: number } | undefined;
    return () => {
      if (this.namedResume !== named || this.observationLaunchId !== launch || (!copy && Date.now() - start > 20_000)) return "stop";
      const status = readStatusLine(this.instanceDir);
      // The screen can confirm before the status line catches up. Never follow a later branch.
      if (!status || status.launch !== launch || status.id === source)
        return pinnedId ? "stop" : "waiting";
      const id = status.id;
      if (id === before?.id || (pinnedId && pinnedId !== id)) return "stop";
      pinnedId = id;
      const path = join(projects, id + ".jsonl");
      let fd: number | undefined;
      try {
        const st = lstatSync(path, { throwIfNoEntry: false });
        if (!st) return copy || pending ? "stop" : "waiting";
        if (!st.isFile() || st.nlink !== 1 || !st.ino || realpathSync(path) !== path) return "stop";
        if (copy) {
          if (st.dev !== copy.dev || st.ino !== copy.ino || st.size < copy.size) return "stop";
          if (st.size === copy.size) return "watch";
        } else {
          if (st.birthtimeMs < start || (pending && (st.dev !== pending.dev || st.ino !== pending.ino || st.size < pending.size))) return "stop";
          pending = st;
        }
        fd = openSync(path, fsConstants.O_RDWR | fsConstants.O_APPEND | fsConstants.O_NOFOLLOW | (fsConstants.O_NONBLOCK ?? 0));
        const same = (now: typeof st) => now.isFile() && now.nlink === 1 && now.dev === st.dev && now.ino === st.ino &&
          now.size === st.size && now.ctimeMs === st.ctimeMs;
        const notReady = copy ? "stop" : "waiting";
        if (!same(fstatSync(fd)) || (!copy && !claudeForkedFrom(fd, source))) return notReady;
        const last = Buffer.alloc(1);
        if (!st.size || readSync(fd, last, 0, 1, st.size - 1) !== 1 || last[0] !== 10) return notReady;
        const title = claudeSessionTitle(fd);
        if (title === "unreadable" || (title !== name && title !== null && !AGEND_FIRST_MESSAGE_TITLE.test(title))) return "stop";
        const current = readStatusLine(this.instanceDir);
        if (current?.launch !== launch || current.id !== id) return "stop";
        if (!same(fstatSync(fd)) || !same(lstatSync(path))) return notReady;
        copy = { id, dev: st.dev, ino: st.ino, size: st.size };
        if (title !== name) {
          const row = Buffer.from(JSON.stringify({ type: "custom-title", customTitle: name, sessionId: id }) + "\n");
          if (!appendClaudeTitleRow(fd, row)) return "stop";
          copy.size += row.length;
        }
        return "watch";
      } catch { return "stop"; } finally { if (fd !== undefined) closeSync(fd); }
    };
  }

  protected override accountSwitchDir(): string | null { return this.instanceDir; }

  constructor(private instanceDir: string, private readonly managedRuntime?: ManagedClaudeRuntime) {
    super();
    this.binaryPath = resolveBinary("claude");
  }

  refreshLaunchBinary(path: string): void { this.binaryPath = path; }

  /** #1811: what the last launch left out and why — the Log tab and daemon.log, never a channel. */
  private quietLaunchNotes: string[] = [];
  consumeQuietLaunchNotes(): string[] { const notes = this.quietLaunchNotes; this.quietLaunchNotes = []; return notes; }

  private assertManagedSelection(config: CliBackendConfig): void {
    if (config.managedClaudeCredential && resolveCredentialProfile(config.backendOptions) !== config.managedClaudeCredential.profile)
      throw new UnsupportedCliError("Managed Claude profile does not match the selected profile");
  }

  buildCommand(config: CliBackendConfig): string {
    this.resetSurveyDigit();
    this.assertManagedSelection(config);
    if (config.managedClaudeCredential && (!this.managedLaunch || ["home", "profile", "id", "revision", "kind"].some(key =>
      this.managedLaunch!.binding[key as keyof ManagedClaudeBinding] !== config.managedClaudeCredential![key as keyof ManagedClaudeBinding])))
      throw new UnsupportedCliError("Managed Claude launch reference is stale or not prepared");
    this.observationModel = config.model;
    const guard = config.classicRestriction ? this.classicGuardLaunch : undefined;
    if (config.classicRestriction?.workspaceReadOnly) {
      const status = this.classicNativeGuard(config.classicRestriction);
      if (!guard || config.skipPermissions !== false || config.agentMode !== "mcp"
        || status.state !== "restart-required" || status.reason !== "load-not-verified"
        || [this.managedMcpPath, "/etc/claude-code/managed-settings.json", "/etc/claude-code/managed-settings.d"]
          .some(path => path && existsSync(path))) throw Error("read_only_unavailable");
    }
    this.manualPermissions = !guard && config.skipPermissions === false;
    this.additionalFolder = this.manualPermissions && config.conversionReference ? additionalFolderDialog(config.conversionReference, randomUUID()) : undefined;
    if (guard && (!this.classicPreparedBinaryStamp || this.classicPreparedBinaryStamp !== this.classicBinaryStamp()))
      throw Error("Restricted room CLI binary changed while preparing its guard");
    if (config.classicRestriction && (this.classicGuardPending.state === "failed"
      || guard && classicPlanDigest(config.classicRestriction) !== guard.digest)) throw Error("Restricted room CLI policy is not current");
    const settingsPath = guard?.settingsPath ?? join(this.instanceDir, "claude-settings.json");
    const mcpConfigPath = guard?.mcpPath ?? join(this.instanceDir, "mcp-config.json");
    const envPrefix = [`AGEND_CLAUDE_LAUNCH_ID=${this.observationLaunchId}`, "CMUX_CLAUDE_HOOKS_DISABLED=1", "CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS=1",
      // M-5340: no "How is Claude doing this session?" question in an agent's pane (documented off switch).
      "CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY=1"];
    // #1699: a named credential profile is its own config dir — its login, account, trust and conversations. No profile:
    // no credential additions or directories; the common observation marker above is independent of profile selection.
    const profileDir = claudeProfileConfigDir(config.backendOptions);
    if (profileDir) {
      prepareCredentialProfileHome(credentialHomeSpec("claude-code")!, profileDir);
      // #1754: the project's auto-memory is the shared one, as on the default login.
      linkSharedClaudeMemory(profileDir, config.workingDirectory, credentialHomeSpec("claude-code")!.sharedRoot());
      envPrefix.push(`CLAUDE_CONFIG_DIR=${shellQuote(profileDir)}`);
    }
    if (!config.managedClaudeCredential && process.env.ANTHROPIC_BASE_URL) envPrefix.push(`ANTHROPIC_BASE_URL=${shellQuote(process.env.ANTHROPIC_BASE_URL)}`);
    // #2010: an opt-in prompt-cache TTL for the main thread and its subagents. Unset: nothing added, the CLI chooses.
    const ttl = promptCacheTtl(config.backendOptions);
    if (ttl) envPrefix.push(`CLAUDE_CODE_PROMPT_CACHE_TTL=${ttl}`, `CLAUDE_CODE_SUBAGENT_PROMPT_CACHE_TTL=${ttl}`);
    // The fleet's API key only where this instance's own config dir has no OAuth login: a key in the environment wins
    // over the login, so reading another dir here bills the wrong account (#1699).
    if (!config.managedClaudeCredential && process.env.ANTHROPIC_API_KEY && !this.hasOAuthSession(profileDir)) {
      envPrefix.push(`ANTHROPIC_API_KEY=${shellQuote(process.env.ANTHROPIC_API_KEY)}`);
    }
    if (guard) {
      envPrefix.splice(envPrefix.indexOf("CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS=1"), 1);
      envPrefix.push("CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS=0", "CLAUDE_CODE_EXPERIMENTAL_CODE_MODE=0",
        "CLAUDE_CODE_DISABLE_AUTO_MEMORY=1", "ENABLE_TOOL_SEARCH=false", "NODE_OPTIONS=''", "NODE_PATH=''");
    }
    const args = ["--settings", settingsPath, "--mcp-config", mcpConfigPath];
    const managedEnv: Record<string, string> = { AGEND_CLAUDE_LAUNCH_ID: this.observationLaunchId,
      CMUX_CLAUDE_HOOKS_DISABLED: "1", CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS: guard ? "0" : "1", CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY: "1" };
    if (profileDir) managedEnv.CLAUDE_CONFIG_DIR = profileDir;
    if (ttl) { managedEnv.CLAUDE_CODE_PROMPT_CACHE_TTL = ttl; managedEnv.CLAUDE_CODE_SUBAGENT_PROMPT_CACHE_TTL = ttl; }
    if (guard) Object.assign(managedEnv, { CLAUDE_CODE_EXPERIMENTAL_CODE_MODE: "0", CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1", ENABLE_TOOL_SEARCH: "false", NODE_OPTIONS: "", NODE_PATH: "" });
    if (config.classicRestriction?.workspaceReadOnly) {
      // Prompt attachments and instruction discovery happen before PreToolUse.
      for (const key of ["CLAUDE_CODE_DISABLE_FILE_MENTIONS", "CLAUDE_CODE_DISABLE_CLAUDE_MDS"]) {
        envPrefix.push(`${key}=1`);
        managedEnv[key] = "1";
      }
    }
    let cmd = `${envPrefix.join(" ")} ${guard ? shellQuote(this.binaryPath) : this.binaryPath} --settings ${guard ? shellQuote(settingsPath) : settingsPath} --mcp-config ${guard ? shellQuote(mcpConfigPath) : mcpConfigPath}`;
    // S-341: "Only AgEnD connectors", where checkOnlyAgendConnectors found it can apply (no managed-mcp.json).
    if (!guard && config.onlyAgendConnectors && this.connectorsOnlyApplied) { cmd += " --strict-mcp-config"; args.push("--strict-mcp-config"); }
    if (guard) {
      cmd += ` --strict-mcp-config --setting-sources '' --disable-slash-commands --no-chrome --permission-mode dontAsk --tools ${shellQuote(guard.tools.join(","))}`;
      args.push("--strict-mcp-config", "--setting-sources", "", "--disable-slash-commands", "--no-chrome", "--permission-mode", "dontAsk", "--tools", guard.tools.join(","));
    } else if (config.skipPermissions !== false) { cmd += " --dangerously-skip-permissions"; args.push("--dangerously-skip-permissions"); }
    // M-4111: an agent that asks before acting starts in manual approvals. Claude Code 2.1.335 starts in Auto mode when no
    // mode is given (no nudge, no setting), where its classifier decides instead of a person. `default` is the CLI's own
    // name for manual mode (2.1.333+ also accept `manual`, an alias for it), so older versions take the same flag.
    // M-4112: a manual-family defaultMode in the person's own Claude settings (acceptEdits, plan) is kept.
    else { const mode = this.additionalFolder ? "default" : claudeLaunchPermissionMode(claudeConfigDirFor(profileDir), config.workingDirectory); cmd += ` --permission-mode ${mode}`; args.push("--permission-mode", mode); }

    if (this.additionalFolder && config.conversionReference) {
      cmd += " --add-dir " + shellQuote(config.conversionReference);
      args.push("--add-dir", config.conversionReference);
    }

    const sessionIdFile = join(this.instanceDir, "session-id");
    // `session-id` belongs to the instance, not the backend. A ClassicBot can
    // switch from Kiro (or another CLI) to Claude while retaining that marker.
    // Claude's bare `--continue` then looks for a conversation in this cwd and
    // exits when the workspace has never had a Claude session. Treat Claude's
    // own project transcript as the source of truth instead of the generic
    // marker alone. This also makes an empty/missing Classic workspace start
    // fresh rather than entering a resume crash loop.
    this.launchConversation = "fresh";
    const retainedGeneral = selectedGeneralHostSession(this.instanceDir, config.instanceName, "claude-code", config.workingDirectory);
    if (retainedGeneral && this.additionalFolder) throw Error("conversionFolder");
    const repairSession = !this.additionalFolder && !config.skipResume && config.resumeSessionId
      && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(config.resumeSessionId) ? config.resumeSessionId : null;
    if (repairSession && retainedGeneral && repairSession !== retainedGeneral) {
      throw new ResumeBlockedError(t("general_location.start_failed"), t("general_location.start_failed"));
    }
    // M-4515: the session's title is the agent's name, not its first message (AgEnD's headers). See claudeSessionNameArg.
    const projects = join(claudeConfigDirFor(profileDir), "projects", claudeProjectKey(config.workingDirectory));
    const named = (transcript: string | null) => claudeSessionNameArg(config, this.instanceDir, this.binaryPath, transcript);
    let sessionName: string | null;
    if (config.claudeConversation) {
      const { id, resume } = config.claudeConversation, path = join(projects, `${id}.jsonl`);
      if (retainedGeneral) {
        try { if (!resume || id !== retainedGeneral || !lstatSync(path).isFile()) throw Error("not its saved conversation"); }
        catch { throw new ResumeBlockedError(t("general_location.start_failed"), t("general_location.start_failed")); }
      }
      this.launchConversation = resume ? "own" : "fresh";
      const flag = resume ? "--resume" : "--session-id";
      cmd += ` ${flag} ${shellQuote(id)}`; args.push(flag, id);
      sessionName = named(resume ? path : null);
    } else if (retainedGeneral) {
      const path = join(projects, `${retainedGeneral}.jsonl`);
      try { if (!lstatSync(path).isFile()) throw Error("not regular"); }
      catch { throw new ResumeBlockedError(t("general_location.start_failed"), t("general_location.start_failed")); }
      this.launchConversation = "own";
      cmd += ` --resume ${shellQuote(retainedGeneral)}`; args.push("--resume", retainedGeneral);
      sessionName = named(path);
    } else if (repairSession) {
      this.launchConversation = "own";
      cmd += ` --resume ${shellQuote(repairSession)}`; args.push("--resume", repairSession);
      sessionName = named(join(projects, `${repairSession}.jsonl`));
    } else if (!this.additionalFolder && !config.skipResume && existsSync(sessionIdFile) && this.hasProjectSession(config.workingDirectory, profileDir)) {
      // `--continue` picks the newest conversation when claude starts, not when its title was read here: another one
      // made newest in between would get the name over a title a person gave it (Prism #5277). A name is therefore
      // only given bound to the conversation that was read — `--resume <that id>`, the one `--continue` would pick
      // now. No unambiguous newest, a newest that is no conversation, or a title that is kept: the plain `--continue`,
      // without a name.
      this.launchConversation = "folder";
      const newest = newestClaudeSession(projects);
      const transcript = newest ? join(projects, `${newest}.jsonl`) : null;
      // Only a real conversation is resumed by id; an empty or metadata-only newest file keeps the plain --continue.
      sessionName = transcript && claudeSessionResumable(transcript) ? named(transcript) : null;
      if (sessionName && newest) { cmd += ` --resume ${shellQuote(newest)}`; args.push("--resume", newest); }
      else { cmd += " --continue"; args.push("--continue"); }
    } else {
      sessionName = named(null);
    }

    if (config.model) {
      const model = validateModel(config.model);
      warnIfModelMismatch("claude-code", model);
      cmd += ` --model ${shellQuote(model)}`; args.push("--model", model);
    }
    // #1811: the configured effort, where this claude takes it (launch-effort.ts); else a quiet note.
    const effort = flagEffort("claude-code", config.effort, this.binaryPath);
    if (effort.arg) { cmd += effort.arg; args.push("--effort", effort.level!); }
    this.quietLaunchNotes = effort.note ? [effort.note] : [];

    this.namedResume = sessionName && config.claudeConversation?.resume
      ? { projects, source: config.claudeConversation.id, name: sessionName, launch: this.observationLaunchId } : undefined;
    if (sessionName) { cmd += ` --name ${shellQuote(sessionName)}`; args.push("--name", sessionName); }

    // Additive system prompt: append fleet instructions without overriding Claude's built-in prompt
    const instrFile = join(this.instanceDir, "fleet-instructions.md");
    if (existsSync(instrFile)) {
      cmd += ` --append-system-prompt-file ${instrFile}`; args.push("--append-system-prompt-file", instrFile);
    }

    if (config.managedClaudeCredential) {
      if (!this.managedLaunch) throw new Error("Managed Claude launch was not prepared");
      return this.managedLaunch.command(args, managedEnv, this.binaryPath);
    }
    return cmd;
  }

  private launchConversation: "own" | "folder" | "fresh" = "fresh";
  /** `--continue` takes the newest conversation of the folder, whoever made it. */
  launchedConversation(): "own" | "folder" | "fresh" { return this.launchConversation; }

  private hasProjectSession(workingDirectory: string, profileDir: string | null): boolean {
    const cwd = workingDirectory.trim();
    if (!cwd) return false;
    const configDir = claudeConfigDirFor(profileDir);
    const encodedCwd = claudeProjectKey(cwd);
    try {
      return readdirSync(join(configDir, "projects", encodedCwd), { withFileTypes: true })
        .some(entry => entry.isFile() && entry.name.endsWith(".jsonl"));
    } catch {
      return false;
    }
  }

  /** S-341: this launch adds --strict-mcp-config for "Only AgEnD connectors" (set by checkOnlyAgendConnectors). */
  private connectorsOnlyApplied = false;
  /** S-341: where this platform's managed-mcp.json would be (a test points it elsewhere). */
  managedMcpPath: string | null = claudeManagedMcpPath();
  /**
   * S-341 "Only AgEnD connectors": --strict-mcp-config leaves out user, local and project servers, plugin servers and
   * claude.ai connectors, so this launch loads only the AgEnD config it is given. Under a managed-mcp.json Claude Code
   * refuses to start with that flag (managed MCP docs), so there it is not applied and the reason says so.
   */
  async checkOnlyAgendConnectors(config: CliBackendConfig, cwd: string): Promise<ConnectorsOnlyStatus> {
    this.connectorsOnlyApplied = false;
    const managed = this.managedMcpPath;
    if (managed && existsSync(managed)) {
      return connectorsOnlyStatus("claude-code", "not-applied", { code: "managed_mcp", detail: "the AgEnD computer has a managed MCP setup (managed-mcp.json), and under it Claude Code can't start with only AgEnD's servers." });
    }
    this.connectorsOnlyApplied = true;
    return connectorsOnlyStatus("claude-code", "active", { leftOut: claudeOwnMcpServerNames(claudeJsonPath(claudeProfileConfigDir(config.backendOptions)), cwd) });
  }

  writeConfig(config: CliBackendConfig): void {
    this.assertManagedSelection(config);
    this.observationLaunchId = randomUUID();
    this.observationStartedAt = Date.now();
    // 1. Write mcp-config.json to instance dir (loaded via --mcp-config)
    const mcpConfigPath = join(this.instanceDir, "mcp-config.json");
    const mcpConfig = { mcpServers: config.mcpServers };
    writeFileSync(mcpConfigPath, JSON.stringify(mcpConfig, null, 2));

    // 2. Write statusline script
    const statusLineCommand = this.writeStatusLineScript();

    // 3. Write claude-settings.json (permissions handled by --dangerously-skip-permissions)
    const settings: Record<string, unknown> = {
      statusLine: {
        type: "command",
        command: statusLineCommand,
      },
    };
    // M-4269: AgEnD's own Bash guard (find -delete / -exec rm, cd on a variable that may be empty). This --settings
    // file only: the person's ~/.claude and project settings are untouched, and their own hooks still run beside it.
    const dangerGuard = writeClaudeDangerGuard(this.instanceDir);
    if (dangerGuard) settings.hooks = dangerGuard;
    // The Bypass Permissions warning appears on a first run (and whenever the
    // user's own settings have not recorded the acceptance) for every launch
    // with --dangerously-skip-permissions. AgEnD passes that flag deliberately,
    // so record the acceptance in the flag-level settings this file is loaded as
    // (--settings): claude 2.1.286 then never paints the dialog (verified live).
    // Only when the flag is actually passed — see buildCommand.
    if (config.skipPermissions !== false) settings.skipDangerousModePermissionPrompt = true;
    // M-5063 (gflow, 12-22): no prompt suggestions. Claude paints one faint in the empty box when a turn ends; nobody
    // types into an agent's pane, and to a reader of the box it looked like a draft. The capture also leaves faint box
    // text out (composerFaint); this keeps the box empty at the source. Flag-level only: the person's own settings
    // are untouched (claude 2.1.355: promptSuggestionEnabled).
    settings.promptSuggestionEnabled = false;
    // AGEND-181: without this the interactive TUI writes empty thinking blocks to its transcript (the API returns no
    // summary unless asked); with it they carry text the chat timeline can show. Applies at the next launch.
    if (config.thinkingSummaries === true) settings.showThinkingSummaries = true;
    // M-4319: the config dir is pinned only where this launch names one (a profile, or the fleet's CLAUDE_CONFIG_DIR):
    // the default login stays on the CLI's own `~/.claude.json`, where preTrust recorded this folder's trust.
    const managedProfileDir = claudeProfileConfigDir(config.backendOptions);
    this.managedLaunch = config.managedClaudeCredential ? prepareManagedClaudeLaunch(config.managedClaudeCredential,
      this.instanceDir, config.workingDirectory, claudeConfigDirFor(managedProfileDir), this.managedRuntime,
      !!managedProfileDir || !!process.env.CLAUDE_CONFIG_DIR?.trim()) : undefined;
    if (config.managedClaudeCredential?.kind === "api-key") settings.apiKeyHelper = this.managedLaunch!.helper;
    this.classicGuardLaunch = undefined;
    if (config.classicRestriction) {
      const staged = stageClaudeClassicGuard({ plan: config.classicRestriction, version: this.classicVersion,
        platform: process.platform, agentMode: config.agentMode, instanceDir: this.instanceDir,
        cwd: config.workingDirectory, mcpServers: classicOwnerMcpServers(config.classicRestriction,
          claudeJsonPath(claudeProfileConfigDir(config.backendOptions)), config.mcpServers), settings });
      this.classicGuardPending = staged.status;
      this.classicGuardLaunch = staged.launch;
    }
    writeFileSync(
      join(this.instanceDir, "claude-settings.json"),
      JSON.stringify(settings),
    );

    // 4. Pre-approve API key to skip interactive prompt on startup
    if (!config.managedClaudeCredential) this.preApproveApiKey(config);

    // 5. Write fleet instructions file (loaded via --append-system-prompt-file)
    if (config.instructions) {
      try { writeFileSync(join(this.instanceDir, "fleet-instructions.md"), config.instructions); } catch { /* best effort */ }
    }
  }

  referenceGranted(folder: string): boolean | null {
    try {
      const status = JSON.parse(readFileSync(join(this.instanceDir, "statusline.json"), "utf8"));
      const dirs = status?.workspace?.added_dirs;
      if (status?._agendLaunchId !== this.observationLaunchId || !Array.isArray(dirs)) return null;
      return dirs.length === 1 && dirs[0] === folder;
    } catch { return null; }
  }

  getContextUsage(): number | null {
    try {
      const sf = join(this.instanceDir, "statusline.json");
      const data = JSON.parse(readFileSync(sf, "utf-8"));
      return data.context_window?.used_percentage ?? null;
    } catch (err) {
      // File may not exist yet during startup — return null to signal unavailable
      return null;
    }
  }

  getSessionId(): string | null {
    try {
      const sf = join(this.instanceDir, "statusline.json");
      const data = JSON.parse(readFileSync(sf, "utf-8"));
      return data.session_id ?? null;
    } catch {
      return null;
    }
  }

  /** #1217: Claude's own words for a session that is not there to resume. */
  resumeMissingPattern(): RegExp {
    return /no conversation found|no conversation to (continue|resume)|no previous (session|conversation)/i;
  }

  quitBlockedByDialog(pane: string): boolean {
    return claudeBackgroundWorkExitActive(pane);
  }
  tellsEndedBackgroundWork(): boolean { return true; }

  // `claude --effort <level>` (low, medium, high, xhigh, max) and a `/effort`
  // slash command in the TUI — verified from `claude --help` on 2026-08-02.
  getEffortStrategy(): "runtime" | "restart" | "unsupported" { return EFFORT_CAPABILITIES["claude-code"].strategy; }
  getEffortLevels(): string[] { return [...EFFORT_CAPABILITIES["claude-code"].levels]; }

  // claude-code has a clean one-shot in-session `/model <name>` → runtime switch.
  getModelSwitchStrategy(): "runtime" | "restart" { return "runtime"; }

  async listModels(): Promise<import("./types.js").ModelOption[]> {
    return [
      { id: "default", label: "default", description: "account default" },
      { id: "sonnet", label: "sonnet" },
      { id: "opus", label: "opus" },
      { id: "haiku", label: "haiku" },
      { id: "opusplan", label: "opusplan", description: "opus plans, sonnet executes" },
      // Capitalised because that is the form verified to work with
      // `claude --model Fable`; the lowercase alias is unconfirmed.
      { id: "Fable", label: "Fable", description: "Claude Fable 5" },
    ];
  }

  /**
   * Full account catalog from `GET /v1/models` using the same OAuth token the
   * usage panel resolves. A model that reports a 1M+ input window and
   * does not have it by default also gets an `<id>[1m]` 1M-context variant: the API cannot say which plans may use it,
   * so a wrong pick surfaces through the model_error pattern above.
   * Any failure (no token, network, non-200) degrades to [] — the static
   * aliases from listModels() always remain available.
   */
  private apiModelReadFailed = false;
  async listApiModels(storeHome?: string): Promise<import("./types.js").ModelOption[]> {
    this.apiModelReadFailed = false;
    try {
      const { getClaudeOAuthToken } = await import("../usage/providers.js");
      // #2072: a profile's own login (its store home), else the default one.
      const token = await getClaudeOAuthToken(storeHome);
      if (!token) { this.apiModelReadFailed = true; return []; }
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), CLI_PROBE_LONGEST_LEAF_MS);
      timer.unref?.();
      const res = await fetch("https://api.anthropic.com/v1/models?limit=100", {
        headers: {
          Authorization: `Bearer ${token}`,
          "anthropic-version": "2023-06-01",
          "anthropic-beta": "oauth-2025-04-20",
        },
        signal: controller.signal,
      });
      clearTimeout(timer);
      if (!res.ok) { this.apiModelReadFailed = true; return []; }
      const body = await res.json() as { data?: Array<{ id?: string; display_name?: string; max_input_tokens?: unknown; capabilities?: unknown }> };
      if (!Array.isArray(body.data)) { this.apiModelReadFailed = true; return []; }
      const options: import("./types.js").ModelOption[] = [];
      for (const model of body.data ?? []) {
        if (!model.id) continue;
        // The account API's own per-model facts, kept for the effort menu and the 1M variants (#3624 follow-up).
        const facts = {
          ...(Number.isFinite(model.max_input_tokens) && (model.max_input_tokens as number) > 0 ? { maxInputTokens: model.max_input_tokens as number } : {}),
          ...(() => { const levels = parseClaudeEffortCapability(model.capabilities); return levels ? { effortLevels: levels } : {}; })(),
        };
        options.push({ id: model.id, label: model.id, ...(model.display_name ? { description: model.display_name } : {}), ...facts });
        // The 1M variant only where the model itself reports 1M+ and does not have it by default (Opus 4.5 and Haiku 4.5
        // report 200K and the API refuses their `[1m]`; Opus 4.7+/Sonnet 5+ need no suffix). This feeds Telegram's
        // "/model → more models"; Web Settings lists the same ones (web-model-groups.ts).
        if (claudeOneMillionOffered(model.id, facts.maxInputTokens)) {
          options.push({ id: `${model.id}[1m]`, label: `${model.id}[1m]`, description: "1M context — plan-dependent", ...facts });
        }
      }
      return options;
    } catch {
      this.apiModelReadFailed = true; return [];
    }
  }

  async probeCLIEnv(config?: CliBackendConfig) {
    const { probeCliVersion } = await import("./types.js");
    const apiModels = await this.listApiModels(config?.credentialStoreHome);
    return {
      version: probeCliVersion(this.binaryPath),
      models: await this.listModels(),
      apiModels,
      ...(this.apiModelReadFailed ? { catalogRefreshFailed: true } : {}),
    };
  }

  /**
   * M-4087: every launch writes its own `claude-credential-<uuid>.json` launch spec (references only, no credential
   * value), and only a full stop removed the current one, so each wake or respawn left one behind. Once the new launch's
   * window is up (the previous CLI is gone: killed by respawn-window -k, or a crashed pane), every other spec in the
   * instance folder goes, leftovers from earlier daemons included (and a write's `.tmp`); this launch's own spec stays.
   */
  launchSpawned(): void {
    const keep = this.managedLaunch?.path;
    let names: string[];
    try { names = readdirSync(this.instanceDir); } catch { return; }
    for (const name of names) {
      if (!/^claude-credential-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.json(?:\.tmp)?$/.test(name)) continue;
      const path = join(this.instanceDir, name);
      if (path === keep) continue;
      try { unlinkSync(path); } catch { /* gone, or not ours to remove: the next launch tries again */ }
    }
  }

  cleanup(_config: CliBackendConfig): void {
    // The CLI is gone before cleanup, so its helper reference can no longer be used.
    if (this.managedLaunch) { try { unlinkSync(this.managedLaunch.path); } catch { /* metadata-only orphan */ } this.managedLaunch = undefined; }
    // mcp-config.json is in instance dir, cleaned up when instance is deleted
  }

  /**
   * Pre-accept Claude Code's workspace trust dialog for this working directory.
   * The interactive TUI blocks a fresh workspace on "Do you trust the files in
   * this folder?" and nothing in tmux answers it, so the process exits and the
   * instance crash-loops. No CLI flag skips it interactively (verified on
   * 2.1.250 — only -p / non-TTY stdout bypass the dialog); the recognised
   * signal is projects[<cwd>].hasTrustDialogAccepted in claude.json. Also marks
   * onboarding complete for an already-authenticated account (see below).
   */
  preTrust(workingDirectory: string, config?: CliBackendConfig): void {
    const cwd = workingDirectory?.trim();
    if (!cwd) return;
    // #1699: trust and onboarding are per config dir — a profile's own `.claude.json`, never the shared one.
    const profileDir = claudeProfileConfigDir(config?.backendOptions);
    const literal = resolve(cwd);
    let canonical = literal;
    try { canonical = realpathSync(literal); } catch { /* not created yet — trust the literal path */ }
    // Trust both spellings when they differ: Claude keys projects by the cwd's
    // realpath but falls back to the unresolved absolute path (see
    // claudeProjectKey above), and which one the TUI sees depends on how tmux
    // entered the directory.
    const paths = canonical === literal ? [canonical] : [canonical, literal];
    try {
      updateClaudeJson(cfg => {
        let projects = cfg.projects as Record<string, unknown> | undefined;
        if (!projects || typeof projects !== "object" || Array.isArray(projects)) {
          projects = {};
          cfg.projects = projects;
        }
        let changed = false;
        for (const p of paths) {
          const existing = projects[p];
          const entry = existing && typeof existing === "object" && !Array.isArray(existing)
            ? existing as Record<string, unknown>
            : {};
          if (entry.hasTrustDialogAccepted === true) continue;
          entry.hasTrustDialogAccepted = true;
          projects[p] = entry;
          changed = true;
        }
        // `claude auth login` (what /login runs) saves the account but, unlike
        // the in-TUI login, never sets hasCompletedOnboarding — so the first
        // launch after /login replays theme → login method → OAuth in the pane
        // even though credentials exist (verified live on 2.1.286). A recorded
        // account is exactly the state claude's own refresh-token login marks as
        // onboarded; do the same, and only then. A fresh machine with no account
        // keeps its onboarding (the startup scan reports the sign-in screen).
        const account = cfg.oauthAccount as { accountUuid?: unknown } | undefined;
        if (cfg.hasCompletedOnboarding !== true && typeof account?.accountUuid === "string" && account.accountUuid) {
          cfg.hasCompletedOnboarding = true;
          changed = true;
        }
        return changed;
      }, profileDir);
    } catch { /* best effort — startup dialog auto-dismiss remains the fallback */ }
  }

  /** Pre-approve ANTHROPIC_API_KEY in claude.json to skip the interactive prompt */
  private preApproveApiKey(config: CliBackendConfig): void {
    const apiKey = process.env.ANTHROPIC_API_KEY;
    if (!apiKey) return;
    const profileDir = claudeProfileConfigDir(config.backendOptions);

    const fingerprint = apiKey.length > 20 ? apiKey.slice(-20) : apiKey;
    try {
      updateClaudeJson(cfg => {
        const existing = cfg.customApiKeyResponses as { approved?: string[]; rejected?: string[] } | undefined;
        const approved = existing?.approved ?? [];
        if (approved.includes(fingerprint)) return false;
        cfg.customApiKeyResponses = {
          approved: [...approved, fingerprint],
          rejected: existing?.rejected ?? [],
        };
        return true;
      }, profileDir);
    } catch { /* best effort — the startup prompt remains the fallback */ }
  }

  /** Check if user has an active OAuth session in claude.json (#1699: the instance's own config dir). */
  private hasOAuthSession(profileDir: string | null): boolean {
    try {
      const cfg = JSON.parse(readFileSync(claudeJsonPath(profileDir), "utf-8"));
      return !!cfg.oauthAccount?.accountUuid;
    } catch {
      return false;
    }
  }

  private writeStatusLineScript(): string {
    const statusFile = join(this.instanceDir, "statusline.json");
    // Use a Node.js script instead of bash to avoid shell injection via statusFile path
    const script = [
      "#!/usr/bin/env node",
      "const fs = require('fs');",
      "let input = '';",
      "process.stdin.on('data', d => input += d);",
      `process.stdin.on('end', () => { try { const data = JSON.parse(input); data._agendLaunchId = process.env.AGEND_CLAUDE_LAUNCH_ID || null; fs.writeFileSync(${JSON.stringify(statusFile)}, JSON.stringify(data)); } catch {} console.log('ok'); });`,
    ].join("\n");
    const scriptPath = join(this.instanceDir, "statusline.js");
    writeFileSync(scriptPath, script, { mode: 0o755 });
    return scriptPath;
  }
}
