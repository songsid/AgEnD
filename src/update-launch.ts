/** Chat updates must survive the fleet's service cgroup being stopped (#1490 row 37). */
import type { ChildProcess } from "node:child_process";
import { execFile } from "./child-process.js";
import { randomBytes } from "node:crypto";
import { appendFileSync, closeSync, existsSync, fchmodSync, openSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join } from "node:path";
import { promisify } from "node:util";
import { agendVersion } from "./agent-whats-new.js";
import { goBackCommand, updateCommand } from "./update-dispatch.js";
import { maskSecrets } from "./log-steps.js";
import { t } from "./locale.js";
import { failureCause } from "./web-update.js";

/** How many bytes to read from the tail of the log when extracting a cause after the updater exits. */
const CAUSE_TAIL_BYTES = 8 * 1024;
/** How many bytes to cap the update.log file at (across all runs). */
export const UPDATE_LOG_FILE_CAP = 400 * 1024;

/**
 * Path of the update log file (mode 0600; raw updater output is written directly — secrets are
 * masked only when extracting the short cause shown in chat; the file itself is owner-readable only).
 */
export function updateLogPath(dataDir: string): string {
  return join(dataDir, "update.log");
}

/**
 * Extract a short human-readable cause from raw updater output.
 * #1947: AgEnD's own install refusal first — the postinstall's "AgEnD cannot be installed here: …" or the preinstall's
 * "AgEnD 2.2 needs Node …" — which npm prints after its `code`/`path` lines (prefixed `npm error`), so it was never
 * shown. Then the last `npm ERR!`/`npm error` summary line or the last `✗` line.
 * Falls back to the last non-blank line. Masks secrets and caps at ~300 chars.
 */
export function extractUpdateCause(output: string): string | null {
  // Lines starting with --- are log headers, not updater output.
  const lines = output.split("\n").map(l => l.trimEnd()).filter(l => Boolean(l) && !l.startsWith("---"));
  if (!lines.length) return null;
  const refusal = lines.map(l => /^(?:npm (?:ERR!|error)\s+)?\s*(AgEnD cannot be installed here: .+|AgEnD 2\.2 needs Node .+)$/i.exec(l)?.[1]).find(Boolean);
  if (refusal) return maskSecrets(refusal).slice(0, 300);
  // npm ERR! ends with !, a non-word char: \b does not anchor here. Use (?:\s|$) instead.
  const npmErrRe = /^npm (ERR!|error)(?:\s|$)/i;
  const npmLines = lines.filter(l => npmErrRe.test(l));
  if (npmLines.length) {
    // npm 10 always ends with "A complete log of this run can be found in: …". Skip that footer.
    // Prefer the first `npm error code` line plus the next for context.
    const codeIdx = npmLines.findIndex(l => /^npm (ERR!|error) code\s/i.test(l));
    if (codeIdx >= 0) {
      const summary = [npmLines[codeIdx], npmLines[codeIdx + 1]].filter(Boolean).join(" — ");
      return maskSecrets(summary).slice(0, 300);
    }
    const meaningful = npmLines.filter(l => !/A complete log of this run can be found in/i.test(l));
    const pick = meaningful.length ? meaningful[meaningful.length - 1] : npmLines[npmLines.length - 1];
    return maskSecrets(pick).slice(0, 300);
  }
  const cross = lines.filter(l => /^\s*[✗✕×✘]/.test(l));
  if (cross.length) return maskSecrets(cross[cross.length - 1]).slice(0, 300);
  return maskSecrets(lines[lines.length - 1]).slice(0, 300);
}

/** Sentences joined with a space, except after full-width punctuation (zh: 「。完整紀錄」, never 「。 完整紀錄」). */
export const joinSentences = (text: string, next: string): string => !text ? next : /[\u3000-\u303f\uff01-\uff0f\uff1a-\uff1f]$/.test(text) ? text + next : `${text} ${next}`;

const PLAIN_VERSION = /^[0-9A-Za-z][0-9A-Za-z.+-]*$/;

/** The version or dist-tag the updater printed, safe to put in a suggested command; else null. Each updater ends the
 *  line its own way: "…", " (its own installer)…" or " (update <id>)" (M-5400). */
function updateTarget(output: string): string | null {
  const to = /Updating AgEnD v\S+ → v(\S+?)(?:\.\.\.| \()/.exec(output)?.[1] ?? /Updating AgEnD to (\S+?)\.\.\./.exec(output)?.[1];
  return to && PLAIN_VERSION.test(to) ? to : null;
}

/**
 * M-5400: the installer's one-liner for a version. Without one it installs the latest stable, so a computer running a
 * prerelease (`running`) is given that prerelease back instead, never the stable.
 */
export function installerCommand(version: string | null, running?: string | null): string {
  const pick = version && PLAIN_VERSION.test(version) ? version
    : running && running.includes("-") && PLAIN_VERSION.test(running) ? running : null;
  return `curl -fsSL https://songsid.github.io/AgEnD/install.sh | ${pick ? `AGEND_VERSION=${pick} ` : ""}bash`;
}

/**
 * #1829: the one-line fix for a failure AgEnD knows, from this run's output (a small lookup; anything else: null).
 * - `agendGone`: the launched `agend` is no longer there (an install that removed it and did not put it back).
 * - npm `ENOTEMPTY` on its rename: a staging directory left by an interrupted install. npm names the same one on every
 *   retry, so the retry fails the same way until it is removed — only that exact directory, and only when it is one of
 *   AgEnD's own (`@songsid/.agend…`), never a pattern.
 * - "systemd does not know …": the activation proof could not read the user manager (#1804): the one-time manual hop.
 */
export function updateFixHint(output: string, opts: { agendGone?: boolean; /** The version that launched the updater. */ running?: string | null } = {}): string | null {
  const target = updateTarget(output);
  // #2264: one repair for an install left half-done — the installer, which puts back or removes what npm left aside.
  const installer = `\`${installerCommand(target, opts.running)}\``;
  if (opts.agendGone) return installer;
  if (/^npm (?:ERR!|error) code ENOTEMPTY\b/im.test(output)) {
    const named = /^npm (?:ERR!|error) dest (.+)$/im.exec(output)?.[1] ?? /ENOTEMPTY[^\n]*rename '[^'\n]+' -> '([^'\n]+)'/.exec(output)?.[1];
    const ours = named && isAbsolute(named) && !/['"\s\\`$]/.test(named)
      && basename(dirname(named)) === "@songsid" && /^\.agend[A-Za-z0-9._-]*$/.test(basename(named));
    if (ours) return t("update.failure.remove_staging", installer);
    return null;
  }
  if (/systemd does not know /.test(output)) return `\`npm i -g --allow-scripts=@songsid/agend @songsid/agend@${target ?? "<version>"} && agend restart\``;   // M-3805: npm 12
  return null;
}

/**
 * Rotate the log file if needed, write a run header, and return an open file descriptor
 * for the child process to write to directly — not a pipe.
 *
 * Using an fd instead of a pipe means the updater can keep writing after the fleet process
 * that spawned it has been stopped: there is no read end to close, so no EPIPE.
 * The caller must closeSync(fd) after spawn so the parent's copy of the fd is released.
 *
 * Returns `null` when the log file cannot be opened (dataDir unwritable, disk full, etc.).
 * In that case the caller should fall back to `stdio: "ignore"` and omit the log note.
 */
export function openUpdateLog(logPath: string, header: string): { fd: number; offset: number } | null {
  // Rotate BEFORE opening the fd the child will use (never write to the same inode concurrently).
  try {
    if (existsSync(logPath) && statSync(logPath).size > UPDATE_LOG_FILE_CAP / 2) {
      const old = readFileSync(logPath);
      writeFileSync(logPath, old.subarray(Math.max(0, old.length - UPDATE_LOG_FILE_CAP / 2)));
    }
  } catch { /* best-effort */ }
  try {
    appendFileSync(logPath, `${header}\n`, { mode: 0o600 });
  } catch { /* best-effort */ }
  let fd: number;
  try {
    fd = openSync(logPath, "a", 0o600);
  } catch {
    return null; // caller falls back to stdio: "ignore" and no log note
  }
  // fchmod: mode param of openSync only applies to new files; existing files keep their mode.
  try { fchmodSync(fd, 0o600); } catch { /* best-effort */ }
  // Record the offset so readRunCause only reads this run's output, not previous runs.
  const offset = (() => { try { return statSync(logPath).size; } catch { return 0; } })();
  return { fd, offset };
}

/**
 * Read only this run's output from the log (from `offset`): its tail, for the cause and the fix.
 * Prevents a run with no output from picking up the previous run's error as the cause.
 */
function readRunTail(logPath: string, offset: number): string | null {
  try {
    const buf = readFileSync(logPath);
    const runBytes = buf.subarray(offset);
    return runBytes.subarray(Math.max(0, runBytes.length - CAUSE_TAIL_BYTES)).toString("utf8");
  } catch { return null; }
}

export interface UpdateLaunchDeps {
  platform: string;
  /** This process's uid: a system manager's scope is root's to ask for (#2274). */
  uid?(): number;
  cgroup(): Promise<string>;
  version(): Promise<string | null>;
  nonce(): string;
}

export const defaultUpdateLaunchDeps: UpdateLaunchDeps = {
  platform: process.platform,
  uid: () => (typeof process.getuid === "function" ? process.getuid() : -1),
  cgroup: async () => {
    const started = performance.now();
    const result = await readFile("/proc/self/cgroup", { encoding: "utf8", signal: AbortSignal.timeout(2000) });
    if (performance.now() - started >= 2000) throw Error("cgroup read deadline");
    return result;
  },
  version: async () => {
    const started = performance.now();
    try {
      const { stdout } = await promisify(execFile)("systemd-run", ["--version"], {
        encoding: "utf8", timeout: 2000, maxBuffer: 64 * 1024,
      });
      return performance.now() - started < 2000 ? stdout : null;
    } catch { return null; }
  },
  nonce: () => randomBytes(16).toString("hex"),
};

/**
 * Which systemd manager runs the service the fleet is in: "user" (a unit below user@UID.service — com.agend.fleet),
 * "system" (a unit of the system manager — the legacy /etc/systemd/system/agend.service, #2274), false (no service: a
 * detached fleet), null (unknown: unreadable, or rows that disagree). Unknown is not proof that a detached child can
 * escape a service's KillMode.
 */
export function serviceManagerOf(text: string): "user" | "system" | false | null {
  if (!text || text.length > 64 * 1024 || text.includes("\0")) return null;
  const rows = text.trimEnd().split("\n");
  const managers = new Set<"user" | "system">();
  for (const row of rows) {
    const parsed = /^(\d+):([^:]*):(\/[^\r\n]*)$/.exec(row);
    if (!parsed || parsed[3].split("/").some(part => part === "." || part === "..")) return null;
    // user@UID.service is the user manager itself, not a fleet stop boundary: the units below it are the user's.
    let underUserManager = false;
    for (const part of parsed[3].split("/")) {
      if (/^user@\d+\.service$/.test(part)) underUserManager = true;
      else if (part.endsWith(".service")) managers.add(underUserManager ? "user" : "system");
    }
  }
  if (managers.size > 1) return null;
  return managers.size ? [...managers][0]! : false;
}

/** Unknown is not proof that a detached child can escape a service's KillMode. */
export function inServiceCgroup(text: string): boolean | null {
  const manager = serviceManagerOf(text);
  return manager === null ? null : manager !== false;
}

export type UpdateLaunch = { ok: true; command: string; args: string[]; scope?: string }
  | { ok: false; reason: string };

/** Same UID, no privileged or remote manager, no credentials in argv. No unsafe detached fallback. */
export async function resolveUpdateLaunch(agend: string, deps: UpdateLaunchDeps = defaultUpdateLaunchDeps, npmDir?: string, pin?: string, goBack?: string): Promise<UpdateLaunch> {
  // M-3140: `pin` pins the update to that exact release (a Hub's recommendation); refused unless it is one.
  // S-327: `goBack` — the Go back from that committed update instead (`agend update --go-back <id>`), in the same scope.
  let plain: ReturnType<typeof updateCommand>;
  if (goBack !== undefined) {
    try { plain = goBackCommand(agend, goBack); } catch { return { ok: false, reason: "the update to go back from isn't an update's id" }; }
  } else {
    try { plain = updateCommand(agend, npmDir, pin); } catch { return { ok: false, reason: "the version to install is not an exact version" }; }
  }
  if (deps.platform !== "linux") return { ok: true, ...plain };
  let before: string;
  try { before = await deps.cgroup(); }
  catch { return { ok: false, reason: "cannot read the fleet's service cgroup" }; }
  const manager = serviceManagerOf(before);
  if (manager === null) return { ok: false, reason: "cannot identify the fleet's service cgroup" };
  if (!manager) return { ok: true, ...plain };
  // #2274: a fleet under the system manager (the legacy agend.service, root) has no user bus; its updater's scope is the
  // system manager's — which only root may ask for.
  if (manager === "system" && (deps.uid?.() ?? -1) !== 0) {
    return { ok: false, reason: "the fleet runs as a system service, and only root can give its updater a scope of its own" };
  }
  let version: string | null;
  try { version = await deps.version(); } catch { version = null; }
  const major = /^systemd (\d+)\b/.exec(version ?? "")?.[1];
  if (!major || Number(major) < 240) return { ok: false, reason: "cannot verify a supported systemd-run for an independent updater scope" };
  // v254 introduced --expand-environment. Older scope implementations pass argv literally.
  // Newer versions must explicitly disable expansion: both "$1" and the installed path are data.
  const expansion = Number(major) >= 254 ? ["--expand-environment=no"] : [];
  const nonce = deps.nonce();
  if (!/^[a-f0-9]{32}$/.test(nonce)) return { ok: false, reason: "cannot allocate an updater scope identity" };
  try {
    if (await deps.cgroup() !== before) return { ok: false, reason: "the fleet's service cgroup changed during update preparation" };
  } catch { return { ok: false, reason: "cannot recheck the fleet's service cgroup" }; }
  const scope = `agend-updater-${nonce}.scope`;
  return { ok: true, command: "systemd-run", scope, args: [
    ...(manager === "user" ? ["--user"] : []), "--scope", "--quiet", "--collect", "--no-ask-password", `--unit=${scope}`,
    ...expansion, "--", plain.command, ...plain.args,
  ] };
}

/** Spawn/manager refusal and nonzero updater exit are visible; exit 75 is the existing pending hand-off. */
export function watchUpdateLaunch(
  child: Pick<ChildProcess, "once">,
  fail: (message: string) => void,
  logPath?: string,
  /** Byte offset into the log file at which this run's output begins. */
  logOffset?: number,
  /** The `agend` the updater runs: there at launch and gone after a failure → reinstalling is the fix (#1829). */
  agendPath?: string,
  /** S-329: a Go back's updater. Its failure reported here is a refusal before anything was restored (this fleet is
   *  still running: the restore needs it stopped), so it never says "try the update again". */
  goBack = false,
  /** Read at launch: once the install is gone, so is its package.json (M-5400). */
  running = agendVersion(),
): void {
  let reported = false;
  const agendAtLaunch = agendPath !== undefined && existsSync(agendPath);

  const report = (reason: string) => {
    if (reported) return;
    reported = true;
    const tail = logPath != null && logOffset != null ? readRunTail(logPath, logOffset) : null;
    // S-329 (leader, frame 4): the cause sentence ends with its own period ("Cause: {0}."), so the updater line's trailing
    // ./。 and leading indent are dropped (never "changed..").
    const cause = tail === null ? null : (extractUpdateCause(tail)?.trim().replace(/[.。]+$/, "") || null);
    const fix = updateFixHint(tail ?? "", { agendGone: agendAtLaunch && !existsSync(agendPath!), running });
    // The persisted marker caps this text at 300 chars: keep the action and log before raw diagnostics.
    // M-2797: the network is what failed: say that plainly (the old version still runs), not "could not finish".
    const offline = !fix && cause !== null && failureCause(cause) === "network";
    fail([
      goBack ? t("update.failure.goBackShell") : fix ? t("update.failure.fix", fix) : offline ? t("update.failure.network") : t("update.failure.shell"),
      ...(logPath ? [t("update.failure.log", logPath)] : []),
      t(goBack ? "update.failure.goBackSummary" : "update.failure.summary", reason),
      ...(cause ? [t("update.failure.cause", cause)] : []),
    ].reduce(joinSentences, ""));
  };

  child.once("error", () => report(t("update.failure.launch")));
  child.once("exit", (code, signal) => {
    if (signal || (code !== 0 && code !== 75)) {
      report(signal ? t("update.failure.interrupted")
        : code == null ? t("update.failure.no_status") : t("update.failure.exit", code));
    }
  });
}
