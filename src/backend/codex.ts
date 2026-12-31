import {
  chmodSync,
  closeSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readlinkSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { execFileSync } from "node:child_process";
import { execFile } from "../child-process.js";
import { codexLocation, reserveCodexProcess } from "../codex-holders.js";
import { CODEX_HUMAN_REVIEWER } from "../windows-cli-providers.js";
import { CONNECTORS_ONLY_LIST_TIMEOUT_MS, codexListedServers, codexServerKey, connectorsOnlyStatus, type ConnectorsOnlyStatus } from "../agend-connectors-only.js";
import { promisify } from "node:util";
import { basename, dirname, join, resolve } from "node:path";
import { stripCodexPassiveHintRow, withCodexPassiveHintTail, codexPaneRows, CODEX_COMPOSER_RULE_ROW, CODEX_EMPTY_PASSIVE_COMPOSER, codexFooterlessResumeComposer, isCodexStatusAutocompleteComposer } from "./codex-footer-hints.js";
import { codexPackageWarning } from "./codex-package.js";
import { type CliBackend, type CliBackendConfig, type CodexTranscriptLocation, type ErrorPattern, type InputUnavailableTransient, type McpServerEntry, type ModelOption, type RuntimeDialog, type StartupDialog, probeCliVersion, resolveBinary, shellQuote, validateModel, validateProvider, warnIfModelMismatch } from "./types.js";
import {
  credentialHomeSpec,
  credentialProfileHome,
  prepareCredentialProfileHome,
  resolveCredentialProfile,
} from "./credential-profile.js";
import { getAgendHome } from "../paths.js";
import { selectedGeneralHostSession } from "../general-binding.js";
import { ResumeBlockedError } from "./types.js";
import { CODEX_MODELS_CACHE_MAX_BYTES, codexShortHomeFor, readCodexEffortLevels, readCodexModelEffortLevels, readCodexModelServiceTiers, resolveCodexLaunchModel } from "./codex-metadata.js";
import { EFFORT_CAPABILITIES } from "./effort-metadata.js";
import { codexEffort } from "./launch-effort.js";
import { codexSpeed } from "./codex-speed.js";
import { appendWithMarker, removeMarker } from "./marker-utils.js";
import { CODEX_PROJECT_DOC_MAX_BYTES } from "../instruction-file-sizes.js";
import { type CodexResumePlan, type ExactCwdSession, checkResumeId, codexSiblingState, codexStateDbAbsent, codexThreadRowExists, cwdRolloutsProvenAbsent, findExactCwdCodexSession, planCodexResume, newestResumableRollout } from "./codex-session-lookup.js";
import { t } from "../locale.js";
import { snapshotCodexQuotaHistory, selectedCodexRolloutPath } from "./codex-quota-history.js";
import { quotaLine, quotaLowLine, quotaPausedLine } from "../quota-notice.js";
import { parse as parseToml } from "smol-toml";
import { codexPolicyRecourseVisible, codexPolicyRecourseCard } from "./codex-policy-recourse.js";
import { codexPrecaution } from "./codex-precaution.js";
import { type HookSource, withCarriedHookTrust } from "./codex-hook-trust.js";
import { logDangerGuard, writeDangerGuardScript } from "./claude-danger-guard.js";
import { withCodexDangerGuard } from "./codex-danger-guard.js";
import { selectionCard } from "../selection-card.js";
/**
 * #2910 D4: a Codex selection AgEnD holds for a person (an approval, a trust variant, a model switch, a session picker),
 * as a card to answer from the dashboard of a web-only fleet. Never the sign-in screen: it is signed in from the
 * dashboard's own sign-in (#2233), not by picking a row in the pane.
 */
const codexSelectionCard = (pane: string) => (/Sign in with ChatGPT|Provide your own API key|Sign in with Device Code/.test(pane) ? null : selectionCard(pane, "Codex"));

const SAFE_MODEL_ID_RE = /^[A-Za-z0-9._:/-]+$/;

/**
 * Whether a pane row is Codex's context footer. Kept when #913 was reverted:
 * #913 introduced it, but #914's pane/ready detection is built on it, and it
 * is pane parsing, not session handling.
 */
/** A status-line Context item, whole (`Context 46% left`) or truncated by a narrow pane (`Context 4…`, `Context …`). */
const CODEX_CONTEXT_ITEM = String.raw`Context[ \t]+(?:\d+%[ \t]+(?:left|used)|\d+…|…)`;
const CODEX_CONTEXT_STATUS_ITEMS = new Set(["context-remaining", "context-used", "context-usage"]);

/**
 * Whatever Codex paints AFTER the footer's own items — its native status fields (`Goal achieved (1h 6m)`, `Goal stalled`,
 * a warnings count …, #1190) — is footer chrome, set apart by a column gap of two or more spaces; they are not listed one
 * by one because Codex keeps adding them. A gap followed by a prompt / bullet / selection / error marker is NOT chrome:
 * that is a draft or a transcript line that happens to start with the same words (and the row must also be the LAST one,
 * under the composer, for any caller to ask). The Goal status (the /goal feature, worded differently per state and prompt
 * language: `Goal achieved (1h 6m)`, `Goal usage: 90 seconds.`, `Goal complete; time used: 90 seconds.`, `Goal 사용량:
 * 45초.`) is recognised by its leading word alone, so it also survives being set off by a single space.
 * ONE grammar for the legacy Context-first footer and for the configured status_line footer.
 */
const CODEX_NATIVE_FOOTER_FIELDS = String.raw`(?:[ \t]{2,}(?![›>•■❯])|[ \t]+(?=Goal\b))\S[^\r\n]*`;

function isCodexContextFooter(row: string): boolean {
  const context = String.raw`Context\s+\d+%\s+(?:left|used)`;
  const legacy = new RegExp(
    String.raw`^\s*${context}(?:${CODEX_NATIVE_FOOTER_FIELDS}|(?:\s+⚠\s+\d+\s+warnings?\b[^\r\n]*)?(?:\s+·\s+\S[^\r\n]*)?)\s*$`,
    "i",
  );
  if (legacy.test(row)) return true;
  // A narrow Codex 0.156 pane may truncate the context item after the
  // authoritative first `session-id` item. Keep structural readiness while
  // /ctx honestly reports context unavailable from a truncated percentage.
  // A Context item that is NOT first (#978) is recognised by
  // CodexBackend.isConfiguredContextFooter(), against the configured items.
  return /^\s*[0-9a-f-]{36}\s+·\s+Context\b[^\r\n]*$/i.test(row);
}

const AGEND_MCP_CLEANUP_LOCK = ".agend-mcp-cleanup.lock";
const AGEND_MCP_CLEANUP_LOCK_STALE_MS = 30_000;
const SQLITE_SIDECAR_RE = /-(?:wal|shm|journal)$/;

/**
 * Remove AgEnD-owned MCP tables from a Codex TOML config without touching
 * unrelated user settings or third-party MCP servers. Track TOML multiline
 * strings so a line such as `[heading]` inside AGEND_DECISIONS cannot be
 * mistaken for the start of another table.
 */
function stripAgendMcpTables(content: string): string {
  const lines = content.split(/(?<=\n)/);
  let skipping = false;
  let multiline: `"""` | `'''` | null = null;
  let removed = false;
  const kept: string[] = [];

  for (const line of lines) {
    if (!multiline) {
      const header = line.match(/^\s*\[([^\]]+)\]\s*(?:#.*)?(?:\r?\n)?$/);
      if (header) {
        const path = header[1].trim();
        skipping = /^mcp_servers\.(?:"|')?agend(?:-|(?=["'.]|$))/i.test(path);
        if (skipping) removed = true;
      }
    }

    if (!skipping) kept.push(line);

    // TOML multiline basic/literal strings may contain table-looking lines.
    // Count unescaped delimiters and toggle only on an odd number.
    for (const delimiter of ['"""', "'''"] as const) {
      if (multiline && multiline !== delimiter) continue;
      let count = 0;
      let pos = 0;
      while ((pos = line.indexOf(delimiter, pos)) !== -1) {
        if (delimiter === "'''" || pos === 0 || line[pos - 1] !== "\\") count++;
        pos += delimiter.length;
      }
      if (count % 2 === 1) multiline = multiline === delimiter ? null : delimiter;
    }
  }

  // Avoid rewriting a clean user config merely to normalize whitespace.
  return removed ? kept.join("") : content;
}

function tomlString(value: string): string {
  // JSON strings are valid TOML basic strings for the values AgEnD emits.
  return JSON.stringify(value);
}

/** Codex 0.156 trusts a linked worktree's common repository root, not its CWD. */
function codexTrustPaths(workingDirectory: string): { cwd: string; root: string } {
  const cwd = realpathSync(resolve(workingDirectory));
  try {
    const commonDir = execFileSync("git", ["-C", cwd, "rev-parse", "--path-format=absolute", "--git-common-dir"], {
      encoding: "utf-8", timeout: 2_000, stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    const canonicalCommonDir = realpathSync(commonDir);
    if (basename(canonicalCommonDir) === ".git") return { cwd, root: dirname(canonicalCommonDir) };
    // Submodules keep their common dir in another repository's .git/modules.
    const topLevel = execFileSync("git", ["-C", cwd, "rev-parse", "--show-toplevel"], {
      encoding: "utf-8", timeout: 2_000, stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return { cwd, root: realpathSync(topLevel) };
  } catch {
    // A non-Git folder is its own Codex trust root.
    return { cwd, root: cwd };
  }
}

function tomlTable(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) && !(value instanceof Date)
    ? value as Record<string, unknown> : null;
}

/**
 * Set one boolean inside a TOML table while leaving unrelated config text
 * intact. Existing tables keep their layout; when the table isn't declared,
 * use the equivalent dotted key in the root table. Table headers embedded in
 * multiline strings are ignored.
 */
function setTomlTableBoolean(content: string, table: string, key: string): string {
  const lines = content.split(/(?<=\n)/);
  let multiline: `"""` | `'''` | null = null;
  const headers: Array<{ index: number; name: string; isArray: boolean }> = [];
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    if (!multiline) {
      const header = line.match(/^\s*(?:\[([^\[\]]+)\]|\[\[([^\[\]]+)\]\])\s*(?:#.*)?(?:\r?\n)?$/);
      if (header) headers.push({ index, name: (header[1] ?? header[2]).trim(), isArray: header[2] !== undefined });
    }
    for (const delimiter of ['"""', "'''"] as const) {
      if (multiline && multiline !== delimiter) continue;
      let count = 0;
      let pos = 0;
      while ((pos = line.indexOf(delimiter, pos)) !== -1) {
        if (delimiter === "'''" || pos === 0 || line[pos - 1] !== "\\") count++;
        pos += delimiter.length;
      }
      if (count % 2 === 1) multiline = multiline === delimiter ? null : delimiter;
    }
  }

  const assignment = new RegExp(`^(\\s*${key}\\s*=\\s*)(?:true|false)(\\s*(?:#.*)?)(\\r?\\n?)$`);
  const tableIndex = headers.findIndex(header => header.name === table && !header.isArray);
  if (tableIndex >= 0) {
    const start = headers[tableIndex].index + 1;
    const end = headers[tableIndex + 1]?.index ?? lines.length;
    for (let index = start; index < end; index++) {
      const existing = lines[index].match(assignment);
      if (existing) {
        lines[index] = `${existing[1]}true${existing[2]}${existing[3]}`;
        return lines.join("");
      }
    }
    if (end > 0 && !lines[end - 1].endsWith("\n")) lines[end - 1] += "\n";
    lines.splice(end, 0, `${key} = true\n`);
    return lines.join("");
  }

  // Inline tables cannot be extended with dotted keys, so update the simple
  // root-level `notice = { ... }` form in place when it is present.
  const rootEnd = headers[0]?.index ?? lines.length;
  const dottedAssignment = new RegExp(`^(\\s*${table}\\s*\\.\\s*${key}\\s*=\\s*)(?:true|false)(\\s*(?:#.*)?)(\\r?\\n?)$`);
  for (let index = 0; index < rootEnd; index++) {
    const existing = lines[index].match(dottedAssignment);
    if (existing) {
      lines[index] = `${existing[1]}true${existing[2]}${existing[3]}`;
      return lines.join("");
    }
    const inline = lines[index].match(new RegExp(`^(\\s*${table}\\s*=\\s*\\{)(.*)(\\})(\\s*(?:#.*)?)(\\r?\\n?)$`));
    if (inline) {
      const option = new RegExp(`(${key}\\s*=\\s*)(?:true|false)`);
      const body = option.test(inline[2])
        ? inline[2].replace(option, "$1true")
        : `${inline[2].trim().length > 0 ? `${inline[2]}, ` : inline[2]}${key} = true`;
      lines[index] = `${inline[1]}${body}${inline[3]}${inline[4]}${inline[5]}`;
      return lines.join("");
    }
  }

  // A dotted assignment is valid in the root table and can extend an implicit
  // parent table created by `[notice.child]` without duplicating `[notice]`.
  const line = `${table}.${key} = true\n`;
  if (rootEnd === 0) lines.unshift(line);
  else if (lines[rootEnd - 1].endsWith("\n")) lines.splice(rootEnd, 0, line);
  else {
    lines[rootEnd - 1] += "\n";
    lines.splice(rootEnd, 0, line);
  }
  return lines.join("");
}

const CODEX_CONTEXT_STATUS_ITEM_RE = /^context-(?:remaining|usage|used)$/;

/** The TUI's effective status_line items: null when unset, "invalid" when unusable. */
function effectiveTuiStatusLine(content: string): string[] | null | "invalid" {
  try {
    const items = tomlTable(tomlTable(parseToml(content))?.tui)?.status_line;
    if (items === undefined) return null;
    return Array.isArray(items) && items.every(item => typeof item === "string") ? items as string[] : "invalid";
  } catch {
    return "invalid";
  }
}

function projectTrustTable(config: unknown, root: string): Record<string, unknown> | null {
  const projects = tomlTable(tomlTable(config)?.projects);
  return projects ? tomlTable(projects[root]) : null;
}

function effectiveProjectTrust(content: string, root: string): unknown {
  return projectTrustTable(parseToml(content), root)?.trust_level;
}

/** Change only the private project's trust value; parse before and after editing. */
function setProjectTrusted(content: string, root: string): string {
  const section = `[projects.${tomlString(root)}]`;
  const parsed = parseToml(content);
  if (projectTrustTable(parsed, root)?.trust_level === "trusted") return content;
  const lines = content.split("\n");
  const tableRows: number[] = [];
  let multiline: `"""` | `'''` | null = null;
  for (let row = 0; row < lines.length; row++) {
    const line = lines[row];
    if (!multiline && /^\s*\[.*\]\s*(?:#.*)?$/.test(line)) tableRows.push(row);
    // A multiline config value can quote an entire pane/config. Treat a
    // project-looking row inside it as data, never as effective TOML.
    for (const delimiter of ['"""', "'''"] as const) {
      if (multiline && multiline !== delimiter) continue;
      let count = 0;
      let pos = 0;
      while ((pos = line.indexOf(delimiter, pos)) !== -1) {
        if (delimiter === "'''" || pos === 0 || line[pos - 1] !== "\\") count++;
        pos += delimiter.length;
      }
      if (count % 2 === 1) multiline = multiline === delimiter ? null : delimiter;
    }
  }
  const headers = tableRows.filter(row => {
    // TOML permits whitespace around dots and quoted/literal table keys.
    // Parse each real header instead of comparing its raw spelling.
    try {
      return projectTrustTable(parseToml(`${lines[row]}\n__agend_trust_probe__ = true\n`), root)?.__agend_trust_probe__ === true;
    } catch { return false; }
  });
  if (headers.length > 1) throw new Error("Duplicate Codex trust project table");
  if (headers.length === 0 && projectTrustTable(parsed, root)) {
    throw new Error("Cannot safely edit Codex trust project table");
  }

  let updated: string;
  if (headers.length === 0) {
    updated = `${content.trimEnd()}\n\n${section}\ntrust_level = "trusted"\n`;
  } else {
    const header = headers[0];
    const end = tableRows.find(row => row > header) ?? lines.length;
    const trustRows: number[] = [];
    for (let row = header + 1; row < end; row++) {
      if (/^\s*(?:trust_level|"trust_level"|'trust_level')\s*=/.test(lines[row])) trustRows.push(row);
    }
    if (trustRows.length > 1) throw new Error("Duplicate Codex trust_level key");
    if (trustRows.length === 1) lines[trustRows[0]] = 'trust_level = "trusted"';
    else lines.splice(header + 1, 0, 'trust_level = "trusted"');
    updated = lines.join("\n");
  }

  // Candidate validation is before atomic write. A spelling the narrow text
  // editor cannot handle must fail closed, never leave Codex with invalid TOML.
  if (effectiveProjectTrust(updated, root) !== "trusted") throw new Error("Codex project trust is not effective");
  return updated;
}

type CodexTrustPrompt = {
  active: boolean;
  folder: string | null;
  root: string | null;
  rootNote: "absent" | "parsed" | "invalid";
  safeChoice: boolean;
  /**
   * The user's decision (hmsg-53600a2c): an AgEnD session always trusts its folder. The cursor is on "Trust and continue"
   * — the default row, where Enter trusts — among only the trust layout's own options, above its enter/esc footer.
   * A digit does not answer this list (0.160 and 0.166: "1" leaves it up), so Enter on this row is the one safe key.
   */
  trustCursor: boolean;
};

/** A folder-trust prompt's cancel option, and the footer that must come with it. */
const CODEX_TRUST_CANCEL_FOOTER: Readonly<Record<string, RegExp>> = {
  "Quit": /^\s*enter continue\s*·\s*esc quit\s*$/i,
  // 0.174 appends ` · ^c quit` to the startup screen's footer when it fits (onboarding/trust_directory.rs); the options are the same.
  "Back to Agent Command Center": /^\s*enter continue\s*·\s*esc back(?:\s*·\s*(?:ctrl\+|\^|⌃)c quit)?\s*$/i,
};

/** Only the bottom, live Codex 0.156 folder-access screen can own stdin. */
function codexTrustPromptState(pane: string): CodexTrustPrompt {
  const noPrompt: CodexTrustPrompt = { active: false, folder: null, root: null, rootNote: "absent", safeChoice: false, trustCursor: false };
  const rows = codexPaneRows(pane);
  let last = rows.length - 1;
  while (last >= 0 && rows[last].trim() === "") last--;
  if (last < 0) return noPrompt;
  let access = -1;
  for (let index = rows.length - 1; index >= 0; index--) {
    if (/^\s{0,2}Folder access\s*$/.test(rows[index])) { access = index; break; }
  }
  if (access < 0 || last - access > 60) return noPrompt;
  const question = rows.findIndex((row, index) => index > access && /^\s{0,2}Trust this folder\?/.test(row));
  if (question < 0 || question >= last) return noPrompt;
  // A ready input row or transcript continuation below the question means the
  // trust dialog is history, not the current interactive region.
  if (rows.slice(question + 1, last + 1).some(row => /^\s*[›❯>]\s*(?!\d+\.)\S/.test(row))) return noPrompt;

  const noteRows = rows.slice(access + 1, question);
  // The folder must be the first content row after the title. Do not let a
  // later repository-root path stand in for a missing folder path.
  const folderRow = noteRows.find(row => row.trim() !== "");
  const folder = folderRow && /^\s{0,2}(?:\/|[A-Za-z]:[\\/])/.test(folderRow) ? folderRow.trim() : null;
  const hasRootNote = noteRows.some(row => /\bNote:|\brepository root\b|Trusting will apply/i.test(row));
  const rootLabel = noteRows.findIndex(row => /\brepository root:/i.test(row));
  const inlineRoot = rootLabel < 0 ? "" : noteRows[rootLabel].split(/\brepository root:/i)[1]?.trim() ?? "";
  const followingRoot = rootLabel < 0 ? "" : noteRows.slice(rootLabel + 1).find(row => row.trim() !== "")?.trim() ?? "";
  const candidateRoot = inlineRoot || followingRoot;
  const root = /^(?:\/|[A-Za-z]:[\\/])/.test(candidateRoot) ? candidateRoot : null;
  const rootNote = !hasRootNote ? "absent" : root ? "parsed" : "invalid";
  const choices = rows.slice(question + 1, last + 1).flatMap((row, offset) => {
    const match = row.match(/^\s*([›❯>]?)\s*(\d+)\.\s+(.+?)\s*$/);
    return match ? [{ row: question + 1 + offset, cursor: match[1], number: match[2], text: match[3] }] : [];
  });
  // Unknown option orders, a moved cursor, a third option, or any different
  // footer are held for a human. Never guess where Enter would land.
  // The cancel option and the footer come as a pair: "Quit" / "esc quit" (onboarding, and every codex before 0.167), or
  // "Back to Agent Command Center" / "esc back" (0.167's startup trust screen, where Esc returns to the command center).
  // Exactly one cancel option, and the footer that belongs to it.
  const cancels = choices.filter(choice => Object.prototype.hasOwnProperty.call(CODEX_TRUST_CANCEL_FOOTER, choice.text));
  const footerFits = cancels.length === 1 && CODEX_TRUST_CANCEL_FOOTER[cancels[0]!.text]!.test(rows[last]);
  const safeChoice = choices.length === 2
    && choices[0].row + 1 === choices[1].row
    && rows.slice(choices[1].row + 1, last).every(row => row.trim() === "")
    && choices[0].cursor === "›" && choices[0].number === "1" && choices[0].text === "Trust and continue"
    && choices[1].cursor === "" && choices[1].number === "2" && cancels[0] === choices[1]
    && footerFits;
  const known = new Set(["Trust and continue", "Open restricted", ...Object.keys(CODEX_TRUST_CANCEL_FOOTER)]);
  // Exactly one selection marker, whichever form (› ❯ >), and it is on Trust; the footer is the one its cancel option
  // pairs with. Two markers, another footer mapping or an unknown option is held — never a guess where Enter lands (#2896 review).
  const atCursor = choices.filter(choice => choice.cursor !== "");
  const trustCursor = choices.length >= 2 && choices.every(choice => known.has(choice.text))
    && choices.every((choice, index) => index === 0 || choice.row === choices[index - 1]!.row + 1)
    && rows.slice(choices[choices.length - 1]!.row + 1, last).every(row => row.trim() === "")
    && atCursor.length === 1 && atCursor[0]!.cursor === "›" && atCursor[0]!.text === "Trust and continue"
    && footerFits;
  return { active: true, folder, root, rootNote, safeChoice, trustCursor };
}

/** Unknown/older trust layouts are still input-blocking, never auto-answered. */
function codexTrustVariantActive(pane: string): boolean {
  if (codexTrustPromptState(pane).active) return true;
  const rows = codexPaneRows(pane);
  let last = rows.length - 1;
  while (last >= 0 && rows[last].trim() === "") last--;
  if (last < 0) return false;
  const start = Math.max(0, last - 22);
  const folderAccess = rows.findIndex((row, index) => index >= start && /^\s{0,2}Folder access\s*$/.test(row));
  if (folderAccess >= 0) {
    const tail = rows.slice(folderAccess + 1, last + 1);
    if (!tail.some(row => /^\s*[›❯>]\s*(?!\d+\.)\S/.test(row))
      && tail.some(row => /^\s*[›❯>]?\s*\d+\.\s+(?:Open restricted|Trust and continue|Quit)\s*$/i.test(row))
      && /(?:enter|esc|quit|cancel)/i.test(rows[last])) return true;
  }
  const question = rows.findIndex((row, index) => index >= start
    && /^\s*(?:Trust this folder\?|Do you trust the files in this folder\?)/i.test(row));
  if (question < 0 || question >= last) return false;
  const tail = rows.slice(question + 1, last + 1);
  // A normal input row after a quoted menu makes it history, not live UI.
  if (tail.some(row => /^\s*[›❯>]\s*(?!\d+\.)\S/.test(row))) return false;
  return tail.some(row => /^\s*[›❯>]?\s*\d+\.\s+\S/.test(row))
    && (/(?:enter|esc|quit|cancel)/i.test(rows[last])
      || /^\s*[›❯>]?\s*\d+\.\s+\S/.test(rows[last]));
}

/**
 * Structural helpers for the codex usage-limit selection menu (#945).
 *
 * Codex shows it once it has ALREADY switched the session to Luna Reserve. The
 * rows above "Continue with Luna Reserve" are the server's own call-to-action
 * buttons (`rateLimitUpsell.ctas` in the account usage reply, rendered by
 * codex-rs/tui chatwidget/backend_banners.rs), so their labels, number and
 * order belong to the account and the day — not to the codex version:
 *
 *   codex 0.156.1, captured live            codex 0.160.0, live replay 2026-10-08
 *   › 1. Reset usage                        › 1. Upgrade
 *     2. Add Credits                          2. Reset usage
 *     3. Continue with Luna Reserve           3. Continue with Luna Reserve
 *     Press enter to confirm or esc to continue working
 *
 * Codex itself appends "Continue with Luna Reserve" as the LAST row, and the
 * "esc to continue working" footer, only while the session is on Luna Reserve;
 * Escape is the picker's cancel (`on_cancel`), which closes it with no action
 * and keeps the composer's draft (codex 0.160.0 and 0.162.0 source, unchanged
 * between them). That makes **Escape** the safe key whatever the server
 * offers. It is sent via sendSpecialKey, NEVER via pasteText (whose implicit
 * Enter would confirm the highlighted server action), and never a digit (a
 * digit selects its row at once).
 *
 * Design:  keys: ["Escape"]  + verifyAfterKeys: true (menu must vanish).
 * No confirmBeforeEnter / keysAfterConfirm needed: Escape cannot select any
 * numbered option — it is handled by sendSpecialKey, never by paste+Enter.
 */

/** MUST match the exact hint row text to prevent false positives. */
const USAGE_LIMIT_ESC_HINT = /^\s*Press enter to confirm or esc to continue working\s*$/i;
/** One numbered option row of the picker; the label is the server's (or codex's own last row). */
const USAGE_LIMIT_OPTION = /^\s*[›❯>]?\s*(\d+)\.\s+(\S.*?)\s*$/;
/** The row codex appends last, and only while the session is on Luna Reserve. */
const USAGE_LIMIT_CONTINUE = "Continue with Luna Reserve";

/**
 * True when the usage-limit selection menu is the **current** interactive
 * region of the pane (not a historical transcript copy).
 *
 * Structural requirements (all must hold):
 *   - The last non-blank row is the hint "Press enter to confirm or esc to continue working"
 *   - Directly above it (blank rows aside) a block of option rows numbered 1..N, nothing between them
 *   - The last option is exactly "Continue with Luna Reserve"; the ones above it are whatever the server sent
 *   - NOT followed by the Codex idle compositor (Context footer / Ask Codex row)
 */
function codexUsageLimitMenuVisible(pane: string): boolean {
  const rows = codexPaneRows(pane);
  let last = rows.length - 1;
  while (last >= 0 && rows[last].trim() === "") last--;
  if (last < 0) return false;

  // The hint row "Press enter to confirm or esc to continue working" must be last.
  if (!USAGE_LIMIT_ESC_HINT.test(rows[last])) return false;

  // The option block, read upwards from the hint: the WHOLE run of numbered rows, which must read N, N-1, … 1 —
  // a numbered row above "1." (another "1.", a "0.") makes it some other list, not this picker.
  let i = last - 1;
  while (i >= 0 && rows[i].trim() === "") i--;
  const labels: string[] = [];
  let expected: number | null = null;
  for (; i >= 0; i--) {
    const option = USAGE_LIMIT_OPTION.exec(rows[i]);
    if (!option) break;
    const n = Number(option[1]);
    if (expected !== null && n !== expected) return false;
    labels.unshift(option[2]);
    expected = n - 1;
  }
  if (expected !== 0) return false;
  if (labels[labels.length - 1] !== USAGE_LIMIT_CONTINUE) return false;

  // Guard: if the Codex compositor (idle prompt + Context footer) is at the
  // bottom, this is scrollback, not the live menu.
  const tail = rows.slice(Math.max(0, last - 10), last).join("\n");
  if (/[›>]\s*Ask Codex to do anything\b/i.test(tail)) return false;
  if (isCodexContextFooter(rows[last])) return false;

  return true;
}

/** Rate-switch prompts are economic choices, not a fixed keyboard position. */
function codexRateSwitchVisible(pane: string): boolean {
  const rows = codexPaneRows(pane);
  let last = rows.length - 1;
  while (last >= 0 && rows[last].trim() === "") last--;
  let title = -1;
  for (let i = last; i >= Math.max(0, last - 18); i--) {
    if (/^\s*(?:Approaching rate limits|Switch to .{1,120} for lower credit usage\?)\s*$/i.test(rows[i])) {
      title = i;
      break;
    }
  }
  if (title < 0) return false;
  const tail = rows.slice(title + 1, last + 1);
  // A copied picker in transcript history is not the currently active menu.
  if (tail.some(row => /^[›>]\s+Ask Codex to do anything\b/.test(row) || isCodexContextFooter(row))) return false;
  return tail.some(row => /^\s*[›❯>]?\s*\d+\.\s*(?:Switch to|Keep current model)\b/i.test(row));
}

/**
 * The exact "Approaching rate limits" picker, as codex 0.157.1 and 0.159.2 both
 * paint it (captured live, tests/fixtures/codex-0157-rate-limit-picker.pane.txt):
 *
 *   Approaching rate limits
 *   Switch to gpt-6-luna for lower credit usage?
 *
 * › 1. Switch to gpt-6-luna                   Fast and affordable model for easier tasks.
 *   2. Keep current model
 *   3. Keep current model (never show again)  Hide future rate limit reminders about switching models
 *
 *   enter select · esc back
 *
 * The cursor starts on 1 = SWITCH, so an Enter (or a delivery's paste+Enter)
 * changes the user's model. Escape selects nothing: it closes the picker, the
 * model stays, and the picker does not come back while usage stays high (live,
 * both versions). Anything that is not exactly this shape — reworded footer,
 * options reordered, a different count — is NOT matched here and stays with the
 * hold-only rate-switch entry, which never presses a key.
 *
 * Bottom-anchored: the hint row must be the last row, the three options directly
 * above it (their wrapped description rows may sit between them), the subtitle
 * and title directly above those. A quote of the picker in the transcript is
 * followed by the composer and never matches.
 */
function codexRateSwitchPickerVisible(pane: string): boolean {
  const rows = codexPaneRows(pane).filter(row => row.trim() !== "");
  // Narrow panes wrap the option descriptions (#1100, the 80x24 AgEnD legacy
  // size: `Fast and affordable model for easier` / `tasks.`). The wrapped rest
  // sits under the description column, indented far past the option markers and
  // carrying none of its own. Only that is tolerated, and only around the
  // options; everything else keeps the exact shape. A row of free text indented
  // that far is a continuation too, which is why the options themselves,
  // the title, the subtitle and the footer are still matched row by row.
  const wrapped = (row: string) => /^[ \t]{6,}\S/.test(row) && !/^\s*[›❯>]?\s*\d+\./.test(row);
  const MAX_WRAPPED = 3;
  let i = rows.length - 1;
  const take = (shape: RegExp, allowWrapped: boolean): boolean => {
    if (allowWrapped) {
      let skipped = 0;
      while (i >= 0 && wrapped(rows[i]) && skipped < MAX_WRAPPED) { i--; skipped++; }
    }
    if (i < 0 || !shape.test(rows[i])) return false;
    i--;
    return true;
  };
  return take(/^\s*enter select\s*[·•]\s*esc back\s*$/i, false)
    && take(/^\s*[›>]?\s*3\.\s+Keep current model \(never show again\)(?:\s{2,}\S.*)?$/, true)
    && take(/^\s*[›>]?\s*2\.\s+Keep current model\s*$/, true)
    && take(/^\s*[›>]?\s*1\.\s+Switch to \S.*$/, true)
    && take(/^\s*Switch to \S.{0,120} for lower credit usage\?\s*$/, false)
    && take(/^\s*Approaching rate limits\s*$/, false);
}

/**
 * The workspace-member limit prompt (#2844), as codex 0.160.0–0.165.0 paint it
 * (`open_workspace_owner_nudge_prompt`, codex-rs/tui chatwidget/rate_limits.rs),
 * captured live on 0.165.0 against the mock's wscredits/wsspend modes:
 *
 *   ■ Your workspace is out of credits. Ask your workspace owner to refill in order to continue.
 *     Usage limit reached
 *     Request a limit increase from your owner to continue using codex. Request increase?
 *
 *     1. Yes (y)
 *   › 2. No (default) (n)
 *
 *     enter select · esc back
 *
 * The other title is "You've reached your workspace credit limit" with "…Ask your
 * workspace owner to add more. Notify owner?". Yes emails the workspace owner;
 * Escape (the prompt's cancel) and No only close it, send nothing, and leave the
 * error row above the composer, where the quota pause reads it.
 *
 * Bottom-anchored, every row exact: the hint last, the two options directly
 * above it, the question (wrapped onto up to three rows on a narrow pane) and its
 * own title above those. A quote in the transcript is followed by the composer
 * and never matches.
 */
const WORKSPACE_LIMIT_PROMPTS: ReadonlyArray<readonly [title: RegExp, question: string]> = [
  [/^\s*Usage limit reached\s*$/, "Request a limit increase from your owner to continue using codex. Request increase?"],
  [/^\s*You['’]ve reached your workspace credit limit\s*$/, "Your workspace is out of credits. Ask your workspace owner to add more. Notify owner?"],
];

function codexWorkspaceLimitPromptVisible(pane: string): boolean {
  const rows = codexPaneRows(pane).filter(row => row.trim() !== "");
  let i = rows.length - 1;
  const take = (shape: RegExp): boolean => {
    if (i < 0 || !shape.test(rows[i])) return false;
    i--;
    return true;
  };
  if (!(take(/^\s*enter select\s*[·•]\s*esc back\s*$/i)
    && take(/^\s*[›❯>]?\s*2\.\s+No \(default\)\s+\(n\)\s*$/)
    && take(/^\s*[›❯>]?\s*1\.\s+Yes\s+\(y\)\s*$/))) return false;
  for (let lines = 1; lines <= 3 && i - lines >= 0; lines++) {
    const question = rows.slice(i - lines + 1, i + 1).map(row => row.trim()).join(" ");
    const title = rows[i - lines];
    if (WORKSPACE_LIMIT_PROMPTS.some(([shape, text]) => question === text && shape.test(title))) return true;
  }
  return false;
}

/**
 * The composer's own `›` row above the footer, or -1. Walking up from the footer, only blank rows and indented rows (the
 * composer's wrapped text, however many lines a long paste takes) may come before it. The first column-zero row decides:
 * a `›` there is the composer; a numbered `›` row is a selection card; any other column-zero row (`•`/`■`/`⚠` output, a
 * status line) means a `›` above it is transcript history, never the composer.
 */
function ownedComposerRow(rows: readonly string[]): number {
  for (let i = rows.length - 1; i >= 0; i--) {
    if (!rows[i].trim() || /^[ \t]/.test(rows[i])) continue;
    return /^[>›][ \t]+\S/.test(rows[i]) && !/^[>›][ \t]+\d+\./.test(rows[i]) ? i : -1;
  }
  return -1;
}

/** S-678: Codex's own sign-in menu, or its "Sign in another way" page: everything from the welcome line to the last row (0.156 to 0.167 captures). */
export function codexSignInScreenActive(pane: string): boolean {
  const rows = pane.split(/\r?\n/).map(row => row.trim()).filter(Boolean);
  if (rows.at(-1) === "Press esc to go back") rows.pop();
  if (rows.pop() !== "Press enter to continue") return false;
  const start = rows.lastIndexOf("Welcome to Codex, OpenAI's command-line coding agent"), menu = start < 0 ? [] : rows.slice(start);
  return menu.length <= 14 && menu.some(row => /^(?:[>›❯] +)?1\. +(?:Sign in with ChatGPT|Use an OpenAI API key)$/.test(row));
}

/** Unknown pickers own stdin too; never type or press Enter into one. */
function codexUnknownSelectionVisible(pane: string): boolean {
  const rows = codexPaneRows(pane);
  let last = rows.length - 1;
  while (last >= 0 && rows[last].trim() === "") last--;
  if (last < 0 || !(/\benter\b.*\besc\b/i.test(rows[last])
    || /^\s*Press enter to continue\s*$/i.test(rows[last]))) return false;
  let selected = -1;
  for (let i = last - 1; i >= Math.max(0, last - 24); i--) {
    if (/^\s*[›❯>]\s+\S/.test(rows[i])) { selected = i; break; }
  }
  if (selected < 0) return false;
  if (/^\s*[›❯>]\s+Ask Codex to do anything\b/.test(rows[selected])) return false;
  return !rows.slice(selected + 1, last + 1).some(row =>
    /^[›>]\s+Ask Codex to do anything\b/.test(row) || isCodexContextFooter(row));
}

/**
 * Status glyphs Codex decorates error lines with (#1215). Quota, rate-limit
 * and auth patterns share this ONE place: the next Codex glyph change must
 * not silently break them the way #1208 broke capacity. `■` U+25A0 and `⚠`
 * U+26A0 are outside the U+2500–U+259F box-drawing/block range the capacity
 * pattern excludes, so they stay valid there too.
 */
export const CODEX_STATUS_GLYPH = String.raw`■|⚠`;
/** A completed failed turn, not Codex's in-progress retry spinner (#2282). */
const CODEX_EXHAUSTED_429_ROW = String.raw`(?:${CODEX_STATUS_GLYPH})[ \t]+exceeded retry limit,[ \t]+last status:[ \t]+429 Too Many Requests[^\r\n]*`;


/**
 * Whether a decorated row is the LIVE transcript item — the last transcript
 * item above the composer, followed only by blank rows / the composer /
 * footer rows, with no later `•`/`■`/`⚠` item (#1215). Same ownership rule
 * as {@link codexAppServerDisconnected}: a quotation of the text inside an
 * answer, or scrollback above a newer turn, is not evidence of anything now.
 * The row pattern is tested against that one row only. Never inline this as
 * a regex lookahead on a whole-pane counting pattern: a live-only pattern
 * maxes at 1, so after the first hit the count never exceeds its baseline
 * and later occurrences are missed.
 */
export function codexLiveRowMatches(pane: string, rowPattern: RegExp): boolean {
  const rows = codexPaneRows(pane);
  while (rows.length && rows[rows.length - 1].trim() === "") rows.pop();
  let composer = -1;
  for (let i = rows.length - 1; i >= Math.max(0, rows.length - 12); i--) {
    if (/^[›>]/.test(rows[i])) { composer = i; break; }
  }
  if (composer < 0) return false;
  if (rows.slice(composer + 1).some(row => /^[•■⚠]/.test(row))) return false;
  let status = composer - 1;
  while (status >= 0 && rows[status].trim() === "") status--;
  if (status < 0) return false;
  const lastIndex = rowPattern.lastIndex;
  try {
    rowPattern.lastIndex = 0;
    return rowPattern.test(rows[status]);
  } finally {
    rowPattern.lastIndex = lastIndex;
  }
}

/**
 * #1099: the Codex TUI lost its app-server. The composer is still painted (empty,
 * or holding the user's draft) but nothing is listening behind it, so a paste
 * only piles up in the input row. Captured from the real binary
 * (0.159.2 / 0.160.0), stage by stage as the app-server stays dead:
 *
 *   ■ Connection lost. Attempting to reconnect…           (0.159.2 only)
 *   • Reconnecting to app-server… (8s)                    (0.159.2)
 *   • Reconnecting to server… (1m 12s)                    (0.160.0; the counter keeps running)
 *   ■ Automatic reconnect could not restore this session. Your draft is still editable. …
 *   ■ Server connection could not be restored
 *   • Reconnect failed — check the endpoint, then relaunch (2m 24s)    (it never recovers)
 *
 * The footer is `ctrl+c quit` with no Context item, which is also why the #978
 * escape hatch ("empty live composer, nothing busy") read this pane as idle.
 *
 * The status row is the live one only when it is the last transcript item above
 * the composer: after it come blank rows, then the composer, then footer rows —
 * and no further `•`/`■` transcript item. A quotation of the text in an answer
 * is followed by more of that answer or by Codex's own `Worked for …` line.
 */
const CODEX_DISCONNECT_ROW = new RegExp(
  String.raw`^[ \t]*•[ \t]+(?:Reconnecting to (?:app-)?server(?:…|\.\.\.)|Reconnect failed[ \t]+—[ \t]+check the endpoint, then relaunch)[ \t]+\(\d+[hms](?:[ \t]+\d+[hms])*\)[ \t]*$`,
  "u",
);
/**
 * M-4156: from codex 0.174 a failed reconnect leaves no status row. Codex hides the status indicator, adds an error
 * item to the transcript, and replaces the footer hints (codex-rs/tui chatwidget/reconnect.rs `reconnect_failed`,
 * snapshot `active_reconnect__reconnect_failed`):
 *
 *   ■ Automatic reconnect failed. Check the server and press Ctrl+R to retry. Your draft is still editable. …
 *   › Ask Codex to do anything
 *     GPT-5.6-Sol default · /tmp/project
 *     ^r reconnect · ^c quit                       (`^r reconnect in Insert mode` with Vim keys)
 *
 * When the session cannot be retried, the hints are only `^c quit` and the item reads
 * `■ Automatic reconnect could not restore this session. …`. The `reconnect` hint is set only by that failure,
 * so it alone is proof. The bare `^c quit` footer also needs the give-up item since the last user message (Codex
 * may add the underlying error, `■ Automatic reconnect timed out while …`, after it).
 */
// The same row may carry a right-aligned item after the hints (context, a Vim mode, a mode indicator or the warnings
// notice: chat_composer.rs `show_right`; lesson #3060), always two or more spaces away.
const CODEX_RECONNECT_FOOTER = /^\s*(?:ctrl\+|\^|⌃)r reconnect(?: in Insert mode)? · (?:ctrl\+|\^|⌃)c quit(?:\s{2,}\S.*)?\s*$/u;
const CODEX_QUIT_ONLY_FOOTER = /^\s*(?:ctrl\+|\^|⌃)c quit(?:\s{2,}\S.*)?\s*$/u;
const CODEX_RECONNECT_GAVE_UP_ITEM = /^■\s+Automatic reconnect (?:failed\. Check the server and press Ctrl\+R to retry\.|could not restore this session\.)/u;
export function codexAppServerDisconnected(pane: string): boolean {
  const rows = codexPaneRows(pane);
  while (rows.length && rows[rows.length - 1].trim() === "") rows.pop();
  let composer = -1;
  for (let i = rows.length - 1; i >= Math.max(0, rows.length - 12); i--) {
    if (/^[›>]/.test(rows[i])) { composer = i; break; }
  }
  if (composer < 0) return false;
  // Nothing after the composer but its draft's continuation rows and the footer.
  const below = rows.slice(composer + 1);
  if (below.some(row => /^[•■⚠]/.test(row))) return false;
  if (below.some(row => CODEX_RECONNECT_FOOTER.test(row))) return true;   // 0.174+: retry offered
  let status = composer - 1;
  while (status >= 0 && rows[status].trim() === "") status--;
  if (status < 0) return false;
  if (CODEX_DISCONNECT_ROW.test(rows[status])) return true;   // ≤ 0.173, and 0.174 while reconnecting
  // 0.174+, no retry: nothing but `^c quit` for hints, and the give-up item among the items since the last user
  // message. Codex may add the underlying error (`■ Automatic reconnect timed out while …`) after it.
  if (!below.some(row => CODEX_QUIT_ONLY_FOOTER.test(row))) return false;
  for (let i = status; i >= 0 && !/^[›>]/.test(rows[i]); i--) {
    if (!rows[i].startsWith("■")) continue;
    // A narrow pane wraps the item onto indented rows: read the whole item, not its first row (#4807 review).
    let item = rows[i];
    for (let j = i + 1; j < rows.length && /^[ \t]+\S/.test(rows[j]); j++) item += ` ${rows[j]}`;
    if (CODEX_RECONNECT_GAVE_UP_ITEM.test(item.replace(/\s+/gu, " "))) return true;
  }
  return false;
}

/**
 * How codex labels Control in its key hints, from codex-rs/tui `key_hint.rs` MODIFIER_LABELS. Up to 0.160 it was
 * always `ctrl+c`. From 0.162 it is `^c` on Linux (where AgEnD runs) and `⌃c` on macOS, while Shift and Alt stay
 * spelled out on Linux (`shift+tab`). The footers below are drawn from these labels, so they say whichever applies.
 */
const CODEX_CTRL = String.raw`(?:ctrl\+|\^|⌃)`;
const CODEX_SESSION_LOCK_FOOTER = new RegExp(String.raw`^\s*r retry\s+(?:f fork\s+)?esc\/${CODEX_CTRL}c\/q exit\b`);
const CODEX_RESUME_CWD_FOOTER = new RegExp(String.raw`^\s*enter continue · esc use session · ${CODEX_CTRL}c quit\s*$`);

/**
 * #984: Codex (0.156+) parks a resumed session behind this screen while
 * another process holds the session's thread-writer lock. Both keys are unsafe
 * to automate: `r` spins while the other writer lives, and `f` (0.157) forks
 * the other instance's conversation and cwd into this one. Match the complete
 * bottom block only, so a transcript that quotes the text cannot hold delivery.
 */
function codexSessionLockVisible(pane: string): boolean {
  const rows = codexPaneRows(pane);
  let last = rows.length - 1;
  while (last >= 0 && rows[last].trim() === "") last--;
  if (last < 0 || !CODEX_SESSION_LOCK_FOOTER.test(rows[last])) return false;
  for (let i = last - 1; i >= Math.max(0, last - 4); i--) {
    if (!/^\s*🔒\s+This conversation is open in another app\b/.test(rows[i])) continue;
    return /^\s*Close it there and press R to continue here\.\s*$/.test(rows[i + 1] ?? "")
      && rows.slice(i + 2, last).every(row => row.trim() === "");
  }
  return false;
}

/**
 * #984: in a git worktree, `codex resume --last` (0.157) can select a sibling
 * worktree's session and then ask which directory to run it in. Every choice
 * is wrong for an unattended instance: Escape and "session directory" move it
 * into the sibling's checkout, "current directory" silently continues the
 * sibling's conversation. Recognise the complete picker so it is held for a
 * human instead of being treated as ready or answered.
 */
function codexResumeCwdPickerVisible(pane: string): boolean {
  const rows = codexPaneRows(pane);
  let last = rows.length - 1;
  while (last >= 0 && rows[last].trim() === "") last--;
  if (last < 0 || !CODEX_RESUME_CWD_FOOTER.test(rows[last])) return false;
  const header = rows.findIndex((row, i) => i >= Math.max(0, last - 16) && i < last
    && /^\s*Working directory · resume\s*$/.test(row));
  if (header < 0) return false;
  const block = rows.slice(header + 1, last);
  return block.some(row => /^\s*[›❯>]?\s*\d\.\s+Use session directory \(/.test(row))
    && block.some(row => /^\s*[›❯>]?\s*\d\.\s+Use current directory \(/.test(row))
    && !block.some(row => /^[›>]\s+Ask Codex to do anything\b/.test(row) || isCodexContextFooter(row));
}

/**
 * M-4286: the installer picker as Codex has drawn it since at least 0.174 (`update_prompt.rs`, the same in 0.175; the
 * real screen captured offline from a cached `version.json`): `Update available · <from> → <to>`, the release-notes
 * row, the three options with one cursor, and a footer that names Escape as skip. Every row is checked; a different
 * Enter-only menu never matches.
 */
function codexUpdatePromptScreenVisible(rows: string[], last: number): boolean {
  // One contiguous block, read upward from the footer: blank rows only between its parts, nothing else in it.
  if (!/^\s*enter continue · esc skip\s*$/.test(rows[last])) return false;
  const blanksAbove = (i: number) => { let j = i; while (j >= 0 && rows[j].trim() === "") j--; return j; };
  const cursor = /^\s*[›❯>]\s/;
  const option = (row: string | undefined, n: number) => new RegExp(`^\\s*(?:[›❯>]\\s+)?${n}\\.\\s+(.*?)\\s*$`).exec(row ?? "")?.[1];
  const third = blanksAbove(last - 1);
  if (third < 2 || option(rows[third], 3) !== "Skip until next version" || option(rows[third - 1], 2) !== "Skip") return false;
  // Option 1 names the installer command and may wrap at a narrow width: its row plus at most four indented
  // continuation rows with no option number, read together as exactly that one option (a cursor on one is refused below).
  let first = third - 2;
  const continuation: string[] = [];
  while (first >= 0 && option(rows[first], 1) === undefined) {
    if (continuation.length === 4 || !/^\s+\S/.test(rows[first]) || /^\s*\d+\./.test(rows[first])) return false;
    continuation.unshift(rows[first].trim());
    first--;
  }
  if (first < 0 || ![option(rows[first], 1), ...continuation].join(" ").match(/^Update now \(runs `[^`]+`\)$/)) return false;
  // Exactly one cursor in the whole block, and it is on one of the three options (never a wrapped continuation).
  if (rows.slice(first, last + 1).filter(row => cursor.test(row)).length !== 1
    || ![rows[first], rows[third - 1], rows[third]].some(row => cursor.test(row))) return false;
  // Directly above option 1 (blank rows only): the release-notes row, and directly above that the header.
  const notes = blanksAbove(first - 1);
  return notes >= 1 && /^\s*Release notes: https:\/\/github\.com\/openai\/codex\/releases\/latest\s*$/.test(rows[notes])
    && /^\s*Update available · \S+ → \S+\s*$/.test(rows[notes - 1]);
}

/** Only the complete, current Codex installer picker may receive Escape. */
function codexUpdatePickerVisible(pane: string): boolean {
  const rows = codexPaneRows(pane);
  let last = rows.length - 1;
  while (last >= 0 && rows[last].trim() === "") last--;
  if (last >= 0 && codexUpdatePromptScreenVisible(rows, last)) return true;
  if (last < 0 || !/^\s*Press enter to continue\s*$/.test(rows[last])) return false;
  for (let first = last - 3; first >= Math.max(0, last - 9); first--) {
    if (!/^\s*[›❯>]\s+1\.\s+Update now\b/.test(rows[first])) continue;
    // At 80 columns Codex 0.153 wraps the installer command to the next row.
    // Permit a bounded continuation, but never another option or cursor.
    const second = rows.findIndex((row, index) => index > first && index <= first + 3
      && /^\s*2\.\s+Skip\s*$/.test(row));
    if (second < 0 || !rows.slice(first + 1, second).every(row =>
      /^\s+\S/.test(row) && !/^\s*[›❯>]?\s*\d+\./.test(row))
      || !/^\s*3\.\s+Skip until next version\s*$/.test(rows[second + 1] ?? "")
      || !rows.slice(second + 2, last).every(row => row.trim() === "")) continue;
    const intro = rows.slice(Math.max(0, first - 14), first);
    if (intro.some(row => /Update available!/.test(row))
      && intro.some(row => /^\s*Release notes: https:\/\/github\.com\/openai\/codex\/releases\/latest\s*$/.test(row))) return true;
  }
  return false;
}

/** The key AgEnD gives one of its servers in this instance's Codex config. */
function codexAgendServerKey(name: string, instanceName: string): string {
  return `${name}-${instanceName}`.replace(/[^A-Za-z0-9_-]/g, "_");
}

function renderMcpServer(name: string, entry: McpServerEntry, instanceName: string): string {
  const mcpName = codexAgendServerKey(name, instanceName);
  const env = { ...entry.env, AGEND_INSTANCE_NAME: instanceName };
  const args = entry.args.map(tomlString).join(", ");
  const envLines = Object.entries(env)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, value]) => `${key} = ${tomlString(value)}`)
    .join("\n");
  return [
    `[mcp_servers.${mcpName}]`,
    `command = ${tomlString(entry.command)}`,
    `args = [${args}]`,
    "tool_timeout_sec = 90",
    "",
    `[mcp_servers.${mcpName}.env]`,
    envLines,
    "",
  ].join("\n");
}

function atomicWritePrivate(path: string, content: string): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const tempPath = join(
    dirname(path),
    `.${basename(path)}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`,
  );
  try {
    writeFileSync(tempPath, content, { encoding: "utf-8", mode: 0o600, flag: "wx" });
    chmodSync(tempPath, 0o600);
    renameSync(tempPath, path);
  } finally {
    try { if (existsSync(tempPath)) unlinkSync(tempPath); } catch {}
  }
}

// Account-aware models_cache.json is preferred. These documented Codex models
// are only a last-resort menu when the TUI has not populated its cache yet.
/** The whole of a codex identity, and the only file a profile owns. */
const CODEX_AUTH_FILE = "auth.json";

/** Upper bound on `codex debug models`; it is one HTTPS round trip plus startup. */
const CODEX_CATALOG_REFRESH_TIMEOUT_MS = 20_000;
const execFileAsync = promisify(execFile);

const CODEX_FALLBACK_MODELS: ModelOption[] = [
  { id: "gpt-5.6-sol", label: "GPT-5.6 Sol", description: "frontier agentic coding" },
  { id: "gpt-5.6-terra", label: "GPT-5.6 Terra", description: "balanced agentic coding" },
  { id: "gpt-5.6-luna", label: "GPT-5.6 Luna", description: "fast, efficient agentic coding" },
];

/** A live Codex status row, whatever its title (#964); see getBusyPattern. */
const CODEX_LIVE_STATUS_ROW = /(?:^|\n)•[ \t]+\S[^\r\n]*?\((?:(?:\d+[hms][ \t]+)+[•·][ \t]+)?esc to interrupt\)(?:[ \t]+·[ \t][^\r\n]*)?[ \t]*(?=\r?\n|$)/i;

/**
 * The elapsed seconds on the LAST live Codex status row (`(5m 51s • esc to interrupt)`), or null when the pane has no
 * live status row or the row shows no elapsed time. Reads only what CODEX_LIVE_STATUS_ROW accepts, so an indented
 * quote of that text in a reply contributes nothing (#1188).
 */
function codexLiveStatusElapsedSeconds(pane: string): number | null {
  const global = new RegExp(CODEX_LIVE_STATUS_ROW.source, "gi");
  let last: string | null = null;
  for (const match of pane.matchAll(global)) last = match[0];
  if (last === null) return null;
  const elapsed = last.match(/\(((?:\d+[hms][ \t]+)+)[•·][ \t]+esc to interrupt\)/i);
  if (!elapsed) return null;
  let seconds = 0;
  for (const part of elapsed[1]!.matchAll(/(\d+)([hms])/gi)) {
    seconds += Number(part[1]) * ({ h: 3600, m: 60, s: 1 } as Record<string, number>)[part[2]!.toLowerCase()]!;
  }
  return seconds;
}

const CODEX_RUN_STATE_STATUS_ITEMS = new Set(["run-state", "status"]);
// Deliberately small allow-list of built-in Codex status_line values. These
// patterns identify positive rendered chrome; unknown/custom items fail closed.
const CODEX_STATUS_LINE_VALUE_PATTERNS: Readonly<Record<string, string>> = {
  model: String.raw`[\p{L}\p{N}][\p{L}\p{N}._:/+-]*`,
  "model-name": String.raw`[\p{L}\p{N}][\p{L}\p{N}._:/+-]*`,
  "model-with-reasoning": String.raw`[\p{L}\p{N}][\p{L}\p{N}._:/+-]*(?:[ \t]+(?:none|low|medium|high|xhigh|max|minimal|standard))?(?:[ \t]+(?:fast|flex|priority))?`,
  reasoning: String.raw`(?:none|low|medium|high|xhigh|max)`,
  "run-state": String.raw`Ready`,
  status: String.raw`Ready`,
  "current-dir": String.raw`(?:[/~.]|[A-Za-z]:[\\/])[^\r\n·]*`,
  "project-name": String.raw`[\p{L}\p{N}_.-]+`,
  project: String.raw`[\p{L}\p{N}_.-]+`,
  "project-root": String.raw`[\p{L}\p{N}_.-]+`,
  hostname: String.raw`[\p{L}\p{N}][\p{L}\p{N}.-]*`,
  "git-branch": String.raw`[\p{L}\p{N}_.\/-]+`,
  "pull-request-number": String.raw`PR[ \t]+#?\d+`,
  "branch-changes": String.raw`(?:No changes|\+\d+[ \t]+-\d+)`,
  "codex-version": String.raw`v?\d+\.\d+\.\d+(?:[-+][\w.-]+)?`,
  "session-id": String.raw`[0-9a-f-]{36}`,
  "thread-id": String.raw`[0-9a-f-]{36}`,
  "context-window-size": String.raw`\d+(?:\.\d+)?[kKmM]?[ \t]+window`,
  "five-hour-limit": String.raw`5h[ \t]+\d+(?:\.\d+)?%(?:[ \t]+(?:left|used))?(?:[ \t]+@?[^\r\n·]+)?`,
  "weekly-limit": String.raw`weekly[ \t]+\d+(?:\.\d+)?%(?:[ \t]+(?:left|used))?(?:[ \t]+@?[^\r\n·]+)?`,
  "used-tokens": String.raw`\d+(?:\.\d+)?[kKmM]?[ \t]+(?:tokens?[ \t]+)?used`,
  "total-input-tokens": String.raw`\d+(?:\.\d+)?[kKmM]?[ \t]+in`,
  "total-output-tokens": String.raw`\d+(?:\.\d+)?[kKmM]?[ \t]+out`,
  "thread-credits": String.raw`\d+(?:\.\d+)?[ \t]+credits?`,
  "estimated-thread-cost": String.raw`[$€£][ \t]*\d+(?:[,.]\d+)?`,
  "fast-mode": String.raw`Fast[ \t]+(?:on|off)`,
  "raw-output": String.raw`Raw output`,
  "task-progress": String.raw`\d+[ \t]*/[ \t]*\d+`,
  // #978: Context items, whole or truncated. Codex keeps the configured item
  // order, so Context may be any segment of the footer.
  "context-remaining": CODEX_CONTEXT_ITEM,
  "context-used": CODEX_CONTEXT_ITEM,
  "context-usage": CODEX_CONTEXT_ITEM,
};

/**
 * Codex's resume-loading screen, during which the composer is drawn but input
 * is not yet live (0.154: paste works, Enter is swallowed). Two header layouts
 * are known; each check anchors on structural rows a transcript cannot fake.
 */
function codexBoxedResumeLoading(rows: string[]): boolean {
  // Anchor to the LAST real Codex header in the viewport.  User input and
  // transcript continuations are indented by the TUI, so an unindented
  // box row cannot be forged merely by discussing this screen — the same
  // self-triggering trap that made whole-pane auth/dialog regexes unsafe.
  let header = -1;
  for (let i = 0; i < rows.length; i++) {
    if (/^│ >_ OpenAI Codex \(v[^)]+\)\s*│\s*$/.test(rows[i])) header = i;
  }
  if (header < 1 || !/^╭─+╮\s*$/.test(rows[header - 1])) return false;

  const close = rows.findIndex((row, i) => i > header && i <= header + 8 && /^╰─+╯\s*$/.test(row));
  if (close < 0) return false;
  const loading = rows.slice(header + 1, close).some(row => /^│ model:\s+loading\b.*│\s*$/.test(row));
  if (!loading) return false;

  // In 0.154.0 this is a standalone status row immediately below the
  // loading card, followed by the apparent input row.  That input is only
  // visual at this phase: paste works, Enter is swallowed.
  const resume = rows.findIndex((row, i) => i > close && i <= close + 4 && /^\s{2}Resuming session…\s*$/.test(row));
  if (resume < 0) return false;
  return rows.slice(resume + 1).some(row => /^›(?:\s|$)/.test(row));
}

/**
 * codex 0.159 dropped the box: `  >_ OpenAI Codex (v…)`, then a short header
 * block (`     loading`, or the cwd plus `  permissions: …` once it paints),
 * then `  Resuming session…` over a live-looking `›` composer. The "loading"
 * row disappears after ~2 frames while "Resuming session…" stays for the whole
 * ~1 s load, so the status row — not the loading row — is what marks it.
 *
 * Anti-forgery: an assistant quoting this screen writes the same indented
 * rows, so the header must come before any transcript row (`›`/`•`), and the
 * composer must be the last thing on screen: a settled session has a footer
 * below it (the status line's session id, then its hints). The loading screen
 * has none — until 0.169.0, whose loading screen shows the bare shortcut hint
 * `  ? for shortcuts` alone under the composer (audit tests/fixtures/codex-audit-0169).
 * That one row is allowed; anything else below the composer still means settled.
 */
function codexUnboxedResumeLoading(rows: string[]): boolean {
  const header = rows.findIndex(row => /^ {2}>_ OpenAI Codex \(v[^)]+\)\s*$/.test(row));
  if (header < 0) return false;
  if (rows.slice(0, header).some(row => /^[›>•]/.test(row))) return false;
  const resume = rows.findIndex((row, i) => i > header && i <= header + 4 && /^ {2}Resuming session…\s*$/.test(row));
  if (resume < 0) return false;
  // Only header-block rows between the header and the status row.
  if (rows.slice(header + 1, resume).some(row => row.trim() !== "" && !/^ {2,}\S/.test(row))) return false;
  const after = rows.slice(resume + 1).map(row => row.trimEnd());
  const composer = after.findIndex(row => row !== "");
  if (composer < 0 || composer > 2 || !/^›(?:\s|$)/.test(after[composer]!)) return false;
  const below = after.slice(composer + 1).filter(row => row !== "");
  return below.length === 0 || (below.length === 1 && /^ {2}\? for shortcuts$/.test(below[0]!));
}

/**
 * M-2266: a one-shot "resume this conversation" for the next launch, written by the fleet (restart_instance with
 * resume_session_id, validated there) into the instance directory and consumed by that launch.
 */
export const CODEX_RESUME_NEXT_FILE = "codex-resume-next.json";
/** The sessions this instance's codex reads: its home's (normally a link to the shared ones), else the shared ones. */
export function codexSessionsDirOf(instanceDir: string): string | undefined {
  return [join(instanceDir, "codex-home"), codexShortHomeFor(instanceDir), process.env.CODEX_HOME?.trim() || join(homedir(), ".codex")]
    .map(home => join(home, "sessions")).find(dir => existsSync(dir));
}
/**
 * M-2266: the conversation the last launch was told to resume (auto or one-shot). The next launch asks codex's
 * database whether that resume took (codex records the thread as it opens it); if it did not, that launch starts
 * fresh once and says so — never the same failing resume again.
 */
export const CODEX_RESUME_ATTEMPT_FILE = "codex-resume-attempt.json";
/** M-2266: conversations an auto-resume could not open (codex refused the id); skipped by later auto-resumes. */
export const CODEX_RESUME_FAILED_FILE = "codex-resume-failed.json";
/** Above this, a resumed rollout carries a note that codex may compact it first. */
export const CODEX_RESUME_LARGE_BYTES = 20 * 1024 * 1024;

/** Pane-only detectors: construction performs no provider, config or session discovery. */
export class CodexPaneDetectors {
  constructor(private readonly paneDetectorContext?: { statusLineItems(): readonly string[] | null; launchMayResume(): boolean; windowsConpty?: boolean; contextlessResume?: boolean; resumeSessionId?(): string | null }) {}
  protected readConfiguredStatusLineItems(): string[] | null { return this.paneDetectorContext?.statusLineItems()?.slice() ?? null; }
  protected trustPaneFields(pane: string): Record<string, unknown> { const state = codexTrustPromptState(pane); return { promptFolder: state.folder, promptRoot: state.root, rootNote: state.rootNote }; }
  protected trustHoldReason(pane: string): Record<string, unknown> { return { ...this.trustPaneFields(pane), reason: "Folder permission needs confirmation on this execution machine" }; }

  /**
   * #1510: the reply-completion guard covers codex, its turn end read from the rollout (task_complete /
   * turn_aborted, recorded on 0.162.0 in tests/fixtures/reply-guard-1510): the pane alone stays busy through a tool
   * run, but the rollout is what proves the turn that took the delivery ended.
   */
  readonly replyCompletionGuard = true;
  readonly turnEndFromTranscript = true;
  readonly binaryName = "codex";
  protected configuredStatusLineItems: string[] | null | undefined;
  protected configuredStatusLinePattern: RegExp | null | undefined;
  /** Whether the last buildCommand launched a resume (`resume <id>` or `--last`). */
  protected lastLaunchResumes = true;

  supportsQueuedInput(): boolean {
    return true;
  }

  /**
   * Codex's input row, from live captures on codex-cli 0.153.4: `› Ask Codex to
   * do anything` when empty, `› <text>` once something is typed or pasted, and
   * the text wraps onto unprefixed continuation rows.
   *
   * NOT bottom-anchored, unlike Kiro's: `Context 63% left` is painted under it.
   * Codex also echoes each submitted message into
   * the transcript with the same `›` prefix, which is why every caller takes
   * the LAST matching row — the transcript echo is always above the input row.
   *
   * The marker alone is deliberately not treated as "ready to accept a paste":
   * the startup update picker highlights its selected option the same way
   * (`› 1. Update now (runs … curl … | sh)`), and pressing Enter there would
   * run an installer. That screen is caught by the dialog probe
   * (updatePickerDialog) before any delivery path reads this pattern.
   */
  getBottomReadyPattern(): RegExp | null {
    return /^\s*›\s?/;
  }

  /** Observed on real Codex 0.156.0: the live input row precedes its footer. */
  isDeliveryInputReadyPane(pane: string): boolean {
    if (codexPrecaution(pane)) return false;
    if (this.nativeContextlessEmpty(pane)) return true;
    const frame = this.composerFrame(pane);
    if (!frame) return false;
    const { rows, contextFooter } = frame;
    if (!contextFooter) {
      if (this.getBusyPattern().test(pane)) return false;
      let liveComposer = rows.length - 1;
      while (liveComposer >= 0 && (/^[ \t⋆]*$/.test(rows[liveComposer]))) liveComposer--;
      return liveComposer >= 0 && /^[>›]\s*Ask Codex to do anything\s*$/.test(rows[liveComposer]);
    }
    // Pasted text may wrap over several continuation rows before the footer.
    // Search only its immediate tail, not a historical transcript prompt.
    for (let i = rows.length - 1; i >= Math.max(0, rows.length - 8); i--) {
      if (/^[>›]\s+\d+\./.test(rows[i])) return false;
      if (/^[>›]\s+\S/.test(rows[i])) return true;
      if (/^[•■⚠]/.test(rows[i])) return false;
    }
    return false;
  }

  /**
   * Complete ownership of a long pasted envelope: the `›` composer row and every wrapped row down to a context footer are
   * proven by ownedComposerRow, however many rows they take. The Enter gate accepts this as well as isDeliveryInputReadyPane,
   * never instead of the dialog, busy and expected-seq checks.
   */
  ownsComposerRows(pane: string): boolean {
    const frame = this.composerFrame(pane);
    if (frame?.contextFooter) return ownedComposerRow(frame.rows) >= 0;
    // A paste owns its wrapped rows, not a new-paste readiness verdict. The native caller still proves its
    // exact payload/operation and current sequence before Enter; a passive footer alone never grants input.
    const rows = this.nativeContextlessRows(pane);
    return rows !== null && ownedComposerRow(rows) >= 0;
  }

  // Codex 0.165 can restore a limit-only session before any Context value exists. This is the known native
  // empty-composer/passive-footer layout, only for a resumed launch with our context-only status configuration.
  // Other layouts retain their existing guard; this is not native's unknown-layout stability fallback.
  private nativeContextlessPattern(): RegExp | null {
    if (!this.paneDetectorContext?.windowsConpty || this.paneDetectorContext.contextlessResume !== true) return null;
    const items = this.readConfiguredStatusLineItems();
    return items?.length === 1 && items[0] === "context-remaining" ? CODEX_EMPTY_PASSIVE_COMPOSER : null;
  }

  private nativeContextlessEmpty(pane: string): boolean {
    const pattern = this.nativeContextlessPattern();
    return !!pattern && (pattern.test(pane) || this.nativeResumeComposerPattern("Ask Codex to do anything")?.test(pane) === true)
      && !codexAppServerDisconnected(pane) && !this.getBusyPattern().test(pane)
      && ![...this.getStartupDialogs(), ...this.getRuntimeDialogs()].some(dialog => dialog.pattern.test(pane) && (!dialog.isActive || dialog.isActive(pane)));
  }

  private nativeResumeComposerPattern(text: "Ask Codex to do anything" | "/status"): RegExp | null {
    return this.nativeContextlessPattern() ? codexFooterlessResumeComposer(text, this.paneDetectorContext?.resumeSessionId?.()) : null;
  }

  private nativeContextlessRows(pane: string): string[] | null {
    if (!this.nativeContextlessPattern() || codexAppServerDisconnected(pane)) return null;
    const rows = codexPaneRows(pane);
    while (rows.length && !rows.at(-1)!.trim()) rows.pop();
    if (isCodexStatusAutocompleteComposer(pane)) return rows;
    if (this.nativeResumeComposerPattern("Ask Codex to do anything")?.test(pane) === true || this.nativeResumeComposerPattern("/status")?.test(pane) === true) return rows;
    const before = rows.length; stripCodexPassiveHintRow(rows);
    if (rows.length === before) return null;
    const remaining = [...rows]; stripCodexPassiveHintRow(remaining);
    return remaining.length === rows.length ? rows : null;
  }

  /**
   * The screen above Codex's footer, shared by both readers: null when the footer is not a Codex footer at all or the
   * app server behind the composer is gone (#1099). `rows` excludes the footer.
   */
  private composerFrame(pane: string): { rows: string[]; contextFooter: boolean } | null {
    // A composer with no app-server behind it accepts text and never submits it (#1099).
    if (codexAppServerDisconnected(pane)) return null;
    const rows = codexPaneRows(pane);
    while (rows.length && !rows[rows.length - 1].trim()) rows.pop();
    stripCodexPassiveHintRow(rows);
    const footer = rows.pop() ?? "";
    // Codex preserves other configured status-line items after the context
    // meter (observed on 0.156.0: "Context 100% left · GPT-6-Astra"). They
    // are footer chrome, not evidence that the input row is unavailable.
    const contextFooter = this.isAnyContextFooter(footer);
    // A deliberately configured status_line may omit Context entirely. In
    // that case require a recognized value from the actual configured item
    // list after Codex's exact empty live-composer row. An arbitrary non-empty
    // footer or a recent transcript echo is not a readiness signal; that was
    // the false-ready hole in the old Layer 2 deny-list attempt (#931/#947).
    if (!contextFooter && !this.isConfiguredStatusLineFooter(footer)) return null;
    return { rows, contextFooter };
  }

  /**
   * Live status chrome that must veto the broad prompt/context ready match.
   *
   * #964: Codex relabels the live status row with the reasoning title
   * (`• Planning the edit (12s • esc to interrupt)`), so "Working" is only one
   * of its titles. Match the row's shape instead, as observed on 0.156/0.157:
   * a column-zero bullet, any title, then the `(… esc to interrupt)`
   * affordance with an optional elapsed time (`12s`, `2m 05s`, `·` or `•`
   * separator), optionally followed by ` · N background terminal(s) …`.
   * Anchoring on the whole row, not on the phrase, keeps an agent reply that
   * merely mentions "esc to interrupt" from pinning the pane as busy.
   */
  getBusyPattern(): RegExp {
    return CODEX_LIVE_STATUS_ROW;
  }

  /** The live status row's own elapsed-seconds counter: a long turn's proof of life (#1188). */
  getLiveProgressTick(pane: string): number | null {
    return codexLiveStatusElapsedSeconds(pane);
  }

  /**
   * Codex 0.154's Astra theme can keep animating a star field around the input
   * box (and its terminal title) after the TUI has returned to the prompt.
   * Those cosmetic redraws keep tmux control mode noisy, so the daemon cannot
   * wait for two seconds of output silence.
   *
   * Do not use getReadyPattern() here: the Codex header, context meter and
   * input chrome remain visible while a turn runs. Require the live EMPTY
   * composer with its footer and no live status row. This stronger proof is
   * also used by pause/nudge callers; drafts have a separate state-only proof.
   */
  isPeriodicRedrawIdlePane(pane: string): boolean {
    if (codexPrecaution(pane)) return false;
    if (codexAppServerDisconnected(pane)) return false;
    if (this.nativeContextlessEmpty(pane)) return true;
    // Astra's 0.154 theme animates U+22C6 star points across otherwise-stable
    // idle chrome.  Remove only that observed decorative glyph; broader
    // punctuation stripping could turn real tool output into a false prompt.
    const rows = codexPaneRows(pane).map(row => row.replace(/⋆/gu, ""));
    while (rows.length && !rows.at(-1)!.trim()) rows.pop();
    stripCodexPassiveHintRow(rows);
    let prompt = -1;
    for (let i = rows.length - 1; i >= 0; i--) {
      if (/^[>›]\s*Ask Codex to do anything\s*$/.test(rows[i])) {
        prompt = i;
        break;
      }
    }
    if (prompt < 0) return false;

    let footer = -1;
    for (let i = prompt + 1; i < Math.min(rows.length, prompt + 7); i++) {
      if (this.isCodexIdleFooter(rows[i])) {
        footer = i;
        break;
      }
      // Only blank/star-only animation rows may separate prompt and footer.
      if (rows[i].trim() !== "") return false;
    }
    if (footer < 0 || rows.slice(footer + 1).some(row => row.trim() !== "")) return false;

    // A real Codex status row is column-zero TUI chrome.  Quoted examples in a
    // user/assistant message are indented and therefore fail closed here.
    const activeRegion = rows.slice(Math.max(0, prompt - 8), prompt);
    if (activeRegion.some(row => /^•\s+\S.*\besc to interrupt\b/i.test(row))) return false;
    return true;
  }

  isDraftIdlePane(pane: string): boolean {
    if (codexAppServerDisconnected(pane) || this.getBusyPattern().test(pane)) return false;
    const frame = this.composerFrame(pane);
    const prompt = frame?.contextFooter ? ownedComposerRow(frame.rows) : -1;
    return !!frame && prompt >= 0 && this.getReadyPattern().test(pane)
      && (!/^[>›][ \t⋆]+Ask Codex to do anything[ \t⋆]*$/.test(frame.rows[prompt])
        || frame.rows.slice(prompt + 1).some(row => row.replace(/⋆/gu, "").trim() !== ""));
  }

  signInScreenActive(pane: string): boolean {
    return codexSignInScreenActive(pane);
  }

  getReadyPattern(): RegExp {
    // Header and context text persist in inline scrollback and even while the
    // CLI is loading or a modal owns stdin. Require the live prompt followed
    // by the Context footer at the *end* of the capture. A valid custom
    // status_line without Context gets a separate configured-item pattern;
    // unknown footer values still fail closed. getBusyPattern vetoes a working
    // turn whose empty composer remains visible.
    // U+22C6 is Codex's observed cosmetic starfield; it can be drawn in the
    // prompt, between prompt/footer, and below the footer. A drafted composer
    // is also idle once this same bottom footer proves it owns the screen.
    // Only indented continuation rows may wrap it; a column-zero output or selection row still breaks ownership.
    const contextReady = withCodexPassiveHintTail(/(?:^|\n)[>›][ \t⋆]+(?!\d+\.)\S[^\r\n]*\r?\n(?:(?:[ \t][^\r\n]*|⋆[ \t⋆]*|─{4,}[ \t]*|)\r?\n)*[ \t⋆]+(?:[0-9a-f-]{36}[ \t]+·[ \t]+)?Context[ \t]+(?:\d+%[ \t]+(?:left|used)|\d+…|…)[^\r\n]*(?:\r?\n[ \t⋆]*)*$/i);
    const footerPattern = this.configuredStatusLineFooterPattern();
    if (!footerPattern) return contextReady;

    // The no-Context alternative requires the exact empty composer followed by
    // a recognized configured Codex status_line value. If run-state is
    // configured, that value must specifically be Ready. This is positive
    // structural proof, never a deny-list of known dialogs.
    const footerSource = footerPattern.source.slice(1, -1);
    const noContextReady = withCodexPassiveHintTail(new RegExp(
      String.raw`(?:^|\n)[>›][ \t⋆]*Ask Codex to do anything[ \t⋆]*\r?\n(?:(?:[ \t⋆]*|${CODEX_COMPOSER_RULE_ROW})\r?\n){0,3}${footerSource}(?:\r?\n[ \t⋆]*)*$`,
      "iu",
    ));
    // #978: a configured footer that carries a Context item in any position
    // is the Context footer: same drafted-composer rule as Context-first. The
    // whole row must match the configured item grammar, so an arbitrary
    // indented line that merely contains `Context N% left` cannot pass.
    const configuredContextReady = this.configuredHasContextItem()
      ? withCodexPassiveHintTail(new RegExp(
        String.raw`(?:^|\n)[>›][ \t⋆]+(?!\d+\.)\S[^\r\n]*\r?\n(?:(?:[ \t][^\r\n]*|⋆[ \t⋆]*|─{4,}[ \t]*|)\r?\n)*(?=[^\r\n]*${CODEX_CONTEXT_ITEM})${footerSource}(?:\r?\n[ \t⋆]*)*$`,
        "iu",
      ))
      : null;
    return new RegExp(
      [contextReady.source, noContextReady.source, configuredContextReady?.source, this.nativeContextlessPattern()?.source,
        this.nativeResumeComposerPattern("Ask Codex to do anything")?.source]
        .filter((source): source is string => !!source)
        .map(source => `(?:${source})`)
        .join("|"),
      "iu",
    );
  }

  protected configuredStatusLineFooterPattern(): RegExp | null {
    if (this.configuredStatusLinePattern !== undefined) return this.configuredStatusLinePattern;
    const items = this.readConfiguredStatusLineItems();
    if (!items?.length) return this.configuredStatusLinePattern = null;
    const configuredPatterns = items
      .map(item => CODEX_STATUS_LINE_VALUE_PATTERNS[item])
      .filter((pattern): pattern is string => pattern !== undefined);
    if (!configuredPatterns.length) return this.configuredStatusLinePattern = null;

    const segment = `(?:${configuredPatterns.join("|")})`;
    const separator = String.raw`[ \t]+·[ \t]+`;
    const hasRunState = items.some(item => CODEX_RUN_STATE_STATUS_ITEMS.has(item));
    // Ready must occupy its own status-line segment. Other configured items
    // may precede/follow it, as Codex joins visible values with ` · `.
    const line = hasRunState
      ? `(?:${segment}${separator})*Ready(?:${separator}${segment})*`
      : `${segment}(?:${separator}${segment})*`;
    // The configured items, then (optionally) the CLI's own native fields — the same rule as the Context-first footer, so a
    // `model · Context 46% left    Goal achieved (1h 6m)` row is the footer too, and the readiness regex built from this
    // source (footerSource) says the same.
    this.configuredStatusLinePattern = new RegExp(`^[ \t⋆]*${line}(?:${CODEX_NATIVE_FOOTER_FIELDS})?[ \t⋆]*$`, "iu");
    return this.configuredStatusLinePattern;
  }

  private isConfiguredStatusLineFooter(row: string): boolean {
    const pattern = this.configuredStatusLineFooterPattern();
    if (!pattern) return false;
    pattern.lastIndex = 0;
    return pattern.test(row);
  }

  protected configuredHasContextItem(): boolean {
    return (this.readConfiguredStatusLineItems() ?? []).some(item => CODEX_CONTEXT_STATUS_ITEMS.has(item));
  }

  /**
   * #978: a Context item in ANY position, accepted only as part of a footer
   * whose every segment matches the configured status_line items. Codex keeps
   * the user's order (`gpt-5.6-sol medium · Context 46% left · ~/x`); an
   * arbitrary indented transcript line that happens to contain the item does
   * not match that grammar. A stale config fails closed, and the daemon's
   * stable-composer escape hatch then keeps the instance from latching.
   */
  // The configured grammar already makes Context a whole segment, so the item
  // test only has to establish that one is present.
  private isConfiguredContextFooter(row: string): boolean {
    return this.configuredHasContextItem()
      && new RegExp(CODEX_CONTEXT_ITEM, "iu").test(row)
      && this.isConfiguredStatusLineFooter(row);
  }

  /** Any footer that proves the Context meter owns the bottom row. */
  private isAnyContextFooter(row: string): boolean {
    return isCodexContextFooter(row) || this.isConfiguredContextFooter(row);
  }

  /**
   * #978 escape hatch: the live, EMPTY Codex composer within the last few
   * non-blank rows, no busy marker, and none of the known selection screens.
   * Deliberately says nothing about the footer, which is what is unknown.
   */
  isStableUnknownLayoutIdlePane(pane: string): boolean {
    if (this.getBusyPattern().test(pane)) return false;
    // The composer is live-looking and the footer is unknown — exactly this
    // proof's blind spot — but there is no server behind it (#1099).
    if (codexAppServerDisconnected(pane)) return false;
    // (No second, wider "esc to interrupt" match here: getBusyPattern() above already reads a live status row of ANY
    // title — #964 — and anchors it to the whole row at column zero, so a reply that quotes the phrase, indented or
    // in prose, cannot pin the escape hatch shut (#991).)
    // A retained queued message (`↳ …` under "Messages to be submitted after
    // next tool call") means work is pending, whatever the composer shows.
    if (/↳|Messages to be submitted/i.test(pane)) return false;
    if (codexUsageLimitMenuVisible(pane) || codexRateSwitchVisible(pane)
      || codexUnknownSelectionVisible(pane) || codexUpdatePickerVisible(pane)) return false;
    const rows = codexPaneRows(pane).filter(row => row.trim() !== "");
    return rows.slice(-6).some(row => /^[>›][ \t⋆]*Ask Codex to do anything[ \t⋆]*$/.test(row));
  }

  private isCodexIdleFooter(row: string): boolean {
    return isCodexContextFooter(row) || this.isConfiguredStatusLineFooter(row);
  }

  /** A proxy reply filters chrome per line; whole-pane readiness is separate. */
  isProxyReplyChromeLine(line: string): boolean {
    return /^\s*[›>]\s+Ask Codex to do anything\s*$/.test(line)
      || this.isAnyContextFooter(line);
  }

  getErrorPatterns(): ErrorPattern[] {
    return [
      // Specific quota codes must precede the generic HTTP 429 classifier:
      // OpenAI returns insufficient_quota with status 429, but switching models
      // cannot repair an exhausted account and would only start a failover loop.
      {
        pattern: new RegExp(
          String.raw`^\s*(?:${CODEX_STATUS_GLYPH}|Error:|API Error:)\s*[\s\S]{0,240}?\b(?:insufficient_quota|billing_hard_limit_reached|exceeded\s+your\s+current\s+quota)\b|^(?:${CODEX_STATUS_GLYPH}) Quota exceeded\. Check your plan and billing details\.\r?$`,
          "im",
        ),
        type: "quota",
        action: "pause",
        message: "OpenAI quota exceeded",
        notice: () => quotaPausedLine("OpenAI", "api_quota"),
      },
      {
        // Codex already exhausted HTTP retries and returned to its composer.
        // The existing conditional continuation preserves context without
        // replaying earlier tool effects. Quota remains a preceding pause.
        pattern: new RegExp(`^${CODEX_EXHAUSTED_429_ROW}$`, "im"),
        type: "rate_limit",
        action: "nudge_continue",
        message: t("inst.codex_rate_retry_stopped"),
        skipCooldown: true,
        skipRecoveryWait: true,
      },
      {
        // Pane history contains the agent's own prose, source code and search
        // results. Bare `rate limit` used to fail over an otherwise healthy
        // Codex merely for discussing this regex. Match machine-readable API
        // forms or an error-decorated terminal line instead.
        pattern: new RegExp(
          String.raw`^\s*unexpected\s+status\s+429\b|^(?![\s\S]{0,240}?${CODEX_EXHAUSTED_429_ROW})[ \t]*(?:${CODEX_STATUS_GLYPH}|Error:|API Error:)\s*[\s\S]{0,240}?(?:["'](?:status|code)["']\s*:\s*429\b|\b(?:rate_limit_exceeded|too_many_requests)\b|\brate limit(?:ed| exceeded| reached)?\b|\btoo many requests\b)`,
          "im",
        ),
        type: "rate_limit",
        action: "failover",
        message: "OpenAI rate limit reached",
      },
      {
        // #4147: the running process cannot reload a changed login. A file-level status check can still pass.
        // Require the exact decorated live error immediately above the last composer, including hard wraps.
        pattern: new RegExp(
          String.raw`^■[ \t]+(?:Your\s+access\s+token\s+could\s+not\s+be\s+refreshed\s+because\s+you\s+have\s+since\s+logged\s+out\s+or\s+signed\s+in\s+to\s+another\s+account\.\s+Please\s+sign\s+in\s+again\.`
          + String.raw`|(?<reconnect>Your\s+access\s+token\s+could\s+not\s+be\s+refreshed\s+because\s+your\s+refresh\s+token\s+(?:was\s+revoked|(?:has\s+already\s+been|was\s+already)\s+used)\.\s+Please\s+(?:log\s+out\s+and\s+)?sign\s+(?:back\s+)?in(?:\s+again)?\.`
          + String.raw`|refresh_token_(?:reused|invalidated)|(?:unexpected\s+status\s+401\b[^›>■•]{0,160}?)?\{[^›>■•]{0,400}?["']code["']\s*:\s*["']refresh_token_(?:reused|invalidated)["'][^›>■•]{0,200}\}))[ \t]*\r?$`
          + String.raw`(?=\n(?:[ \t]*\n)*[›>][^\n]*(?:\n(?![•■⚠›>])[^\n]*)*(?![\s\S]))`,
          "mu",
        ),
        type: "stale_auth",
        action: "pause",
        historyUntilLiveComposer: true,
        message: "Codex cannot refresh the running process's sign-in — restart this agent",
        notice: match => match?.groups?.reconnect ? t("needs.reason.backend_signin") : t("inst.codex_stale_auth"),
      },
      {
        // Same false-positive boundary as rate limits: `authentication` is a
        // normal English/code word. Require a structured 401/code or a
        // decorated CLI error line before pausing every instance on the shared
        // credential. A reuse error already handled (or baselined as history)
        // above must not fall through to the shared login check.
        pattern: new RegExp(
          String.raw`^\s*(?!■?[^›>■•]{0,640}?["']code["']\s*:\s*["']refresh_token_(?:reused|invalidated)["'])(?:unexpected\s+status\s+401\b|(?:${CODEX_STATUS_GLYPH}|Error:|API Error:)\s*[\s\S]{0,240}?(?:["'](?:status|code)["']\s*:\s*401\b|\b(?:invalid_api_key|authentication_error)\b|\b401\s+Unauthorized\b|\bauthentication (?:failed|error)\b|\binvalid api key\b))`,
          "im",
        ),
        type: "auth_error",
        action: "pause",
        message: "OpenAI authentication error",
      },
      // Codex writes the apostrophe as U+2019 ("You’ve hit your usage limit.") since
      // 0.156 and as ASCII before (0.153.4): both must match, or no usage limit
      // ever pauses the instance (#1098).
      { pattern: /you['’]ve hit your usage limit/i, type: "quota", action: "pause", message: "Codex usage limit reached — upgrade plan required",
        notice: () => quotaPausedLine("Codex", "usage") },
      {
        // The terminal stage of a lost app-server (#1099): Codex has given up
        // reconnecting and says so, with a counter that never stops. Nothing
        // recovers from here without a relaunch, and every message sent in the
        // meantime waits for an idle that cannot come. Only the LIVE row counts:
        // directly above the LAST composer with no later transcript item or composer
        // (the same test as codexAppServerDisconnected, as a lookahead), so text that
        // merely quotes it does not raise this.
        pattern: new RegExp(
          String.raw`^[ \t]*•[ \t]+Reconnect failed[ \t]+—[ \t]+check the endpoint, then relaunch[ \t]+\(\d+[hms](?:[ \t]+\d+[hms])*\)[ \t]*$`
          + String.raw`(?=\n(?:[ \t]*\n)*[›>][^\n]*(?:\n(?![•■⚠›>])[^\n]*)*(?![\s\S]))`,
          "mu",
        ),
        type: "network",
        action: "notify",
        message: "Codex lost its app-server connection and could not reconnect — restart the instance (messages cannot be delivered until then)",
      },
      {
        // M-4156: the same terminal stage from codex 0.174, which shows no status row (see codexAppServerDisconnected).
        // A failure Codex can retry leaves the footer `^r reconnect · ^c quit` (a right-aligned item may follow on the
        // row). Only the LIVE footer counts: it is the last non-blank row of the pane.
        pattern: new RegExp(String.raw`^[ \t]*${CODEX_CTRL}r reconnect(?: in Insert mode)? · ${CODEX_CTRL}c quit(?:[ \t]{2,}\S[^\n]*)?[ \t]*$(?![\s\S]*\S)`, "mu"),
        type: "network",
        action: "notify",
        message: "Codex lost its server connection and its automatic reconnect failed — press Ctrl+R in its pane to retry, or restart the instance (messages cannot be delivered until then)",
      },
      {
        // M-4156: 0.174's failure Codex cannot retry: the give-up item with no user row between it and the LAST
        // composer (Codex may add the underlying error after it), then only the bare `^c quit` footer at the end. A
        // narrow pane wraps the item onto indented rows, so any word gap may be a line break. Up to 0.173 the same item
        // is followed by the `• Reconnect failed …` row the pattern above owns, at whatever indent that one accepts:
        // that row ends this one, so the pane raises one notice (#4807 review).
        pattern: new RegExp(
          String.raw`^■[ \t]+` + "Automatic reconnect could not restore this session.".split(" ").map(word => word.replace(".", String.raw`\.`)).join(String.raw`(?:[ \t]+|[ \t]*\n[ \t]+)`)
          + String.raw`(?:(?!\n(?:[›>]|[ \t]*•[ \t]+Reconnect failed[ \t]+—[ \t]+check the endpoint, then relaunch\b))[\s\S])*`
          + String.raw`\n[›>][^\n]*(?:\n(?![•■⚠›>])[^\n]*)*?\n[ \t]*${CODEX_CTRL}c quit(?:[ \t]{2,}\S[^\n]*)?[ \t]*$(?![\s\S]*\S)`,
          "mu",
        ),
        type: "network",
        action: "notify",
        message: "Codex lost its app-server connection and could not reconnect — restart the instance (messages cannot be delivered until then)",
      },
      {
        // Codex reports an unknown model either as a TUI metadata fallback or
        // as a ChatGPT-account API rejection. Use whitespace-aware phrases so
        // capture-pane hard wraps do not hide either form.
        // Codex quotes the slug with BACKTICKS ("Model metadata for `x` not found.",
        // verified live on 0.160.0 and in the 0.153.4–0.160.0 binaries). The old
        // pattern only took ASCII quotes, so it could never match a real line.
        pattern: /model\s+metadata\s+for\s+['"`‘’“”][^'"`‘’“”]+['"`‘’“”]\s+not\s+found\.\s+defaulting\s+to\s+fallback\s+metadata|model\s+is\s+not\s+supported\s+when\s+using\s+codex\s+with\s+a\s+chatgpt\s+account/i,
        type: "model_error",
        action: "notify",
        message: "Codex model unavailable — use /model to switch",
      },
      {
        // A capacity rejection is a completed failed turn: Codex returns to its
        // prompt without an answer, with its context intact. Keep this anchored to
        // the exact decorated TUI line so ordinary prose about model capacity
        // cannot trigger anything on an otherwise healthy instance. The status
        // glyph is decoration that changes between Codex versions and error classes
        // (`■` U+25A0 on 0.159.2 and 0.160.0, `⚠` U+26A0 before), so any one
        // "Other Symbol" glyph (optionally with its emoji selector) opens the line —
        // never a bullet, dash, quote marker or number, which prose and the model's
        // own transcript items use (`•`, `-`, `>`). The sentence must fill the line,
        // from column 0. Box drawing and block elements (U+2500–U+259F) are
        // excluded up front: they are `So` too, but a left-border popup or
        // table row (`│ …`) is chrome, not a status line. The CLI is
        // already back at the prompt, so skipRecoveryWait avoids an extra wait.
        // action "nudge_continue": tell the user, then about a minute later tell
        // the agent to keep going (the lifecycle bounds this to 3 per 30 minutes,
        // then pauses; see #905). No restart — nothing would re-send the turn — and
        // no model switch. skipCooldown: each NEW capacity line is a new episode,
        // including a second one right after the nudge.
        pattern: /^(?![─-▟])\p{So}\uFE0F? Selected model is at capacity\. Please try a different model\.\r?$/mu,
        type: "model_error",
        action: "nudge_continue",
        message: t("inst.codex_model_capacity"),
        skipCooldown: true,
        skipRecoveryWait: true,
      },
      // Workspace (business) accounts report exhaustion differently from personal
      // ones, with codex's own rows (codex-rs/protocol error.rs and tui
      // turn_runtime.rs, unchanged 0.160.0–0.165.0):
      //   member: "■ Your workspace is out of credits. Ask your workspace owner to refill in order to continue."
      //           "■ You hit your spend cap set by the owner of your workspace. Ask an owner to increase your spend cap to continue."
      //   owner:  "■ You're out of credits. Your workspace is out of credits. Add credits to continue using Codex."
      //           "■ Your workspace is out of credits. Add credits to continue."
      //           "■ You hit your spend cap set in your workspace. Increase your spend cap to continue."
      //           "■ Usage limit reached. You've reached your usage limit. Increase your limits to continue using codex."
      // Neither `insufficient_quota|billing` nor `you've hit your usage limit`
      // matches them.
      //
      // pause, not notify: nothing works until someone refills or raises the cap.
      // Anchored to the status glyph in COLUMN 0, because these skip the
      // usage-window check (a workspace limit is not one of those windows, so the
      // check would call it "available"): codex draws its own error cells there,
      // while an agent's message, quote or code block is indented under its `•`
      // (captured live, tests/fixtures/codex-0165-workspace-quoted.pane.txt).
      // `\s+` at each word gap: capture-pane runs without -J, so tmux's hard wrap
      // can land a newline anywhere in the sentence. A resumed transcript reprints
      // these rows, and the first live composer of a spawn takes them as history.
      {
        pattern: new RegExp(String.raw`^(?:${CODEX_STATUS_GLYPH})[ \t]+(?:You['’]re\s+out\s+of\s+credits\.\s+)?Your\s+workspace\s+is\s+out\s+of\s+credits\.`, "m"),
        type: "quota",
        action: "pause",
        message: "Codex workspace credits exhausted — workspace owner must refill",
        notice: () => quotaPausedLine("Codex", "workspace_credits"),
        skipUsageVerify: true,
        historyUntilLiveComposer: true,
      },
      {
        pattern: new RegExp(String.raw`^(?:${CODEX_STATUS_GLYPH})[ \t]+You\s+hit\s+your\s+spend\s+cap\s+set\s+(?:by\s+the\s+owner\s+of|in)\s+your\s+workspace\.`, "m"),
        type: "quota",
        action: "pause",
        message: "Codex workspace spend cap reached — workspace owner must raise it",
        notice: () => t("inst.quota_spend_cap"),
        skipUsageVerify: true,
        historyUntilLiveComposer: true,
      },
      {
        pattern: new RegExp(String.raw`^(?:${CODEX_STATUS_GLYPH})[ \t]+Usage\s+limit\s+reached\.\s+You['’]ve\s+reached\s+your\s+usage\s+limit\.\s+Increase\s+your\s+limits`, "m"),
        type: "quota",
        action: "pause",
        message: "Codex workspace usage limit reached — increase the workspace limits to continue",
        notice: () => quotaPausedLine("Codex", "workspace_usage"),
        skipUsageVerify: true,
        historyUntilLiveComposer: true,
      },
      // Codex warns at 10% and 5% remaining, and scopes the limit by period —
      // "weekly" alone missed every `monthly limit` warning.
      //
      // `\s+` at EVERY word gap (not literal spaces) because capture-pane runs without -J,
      // so tmux's hard wrap can land a newline (plus continuation-line padding)
      // at any of these word gaps. The trailing "Run /status for a breakdown."
      // is deliberately NOT part of the pattern — that tail is what actually
      // wrapped in the reported case.
      //
      // `of your <period> limit` is load-bearing: it's what keeps the pattern
      // off the agent's own prose about percentages.
      {
        pattern: /less\s+than\s+(\d+)\s*%\s+of\s+your\s+(hourly|daily|weekly|monthly)\s+limit/i,
        type: "quota",
        action: "notify",
        message: "Codex usage limit running low",
        quotaAdvisory: true,
        formatMessage: (m) => `Codex ${m[2].toLowerCase()} limit: less than ${m[1]}% left`,
        notice: (m) => (m ? quotaLowLine(m[2]!, m[1]!) : quotaLine("Codex", "usage")),
      },
      // M-4093: codex names a 5-hour window "5h" (get_limits_duration) and prints its warning next to the weekly one.
      // A pattern of its own, not one more alternative above: the daemon reports a pattern's LAST match, so a shared
      // pattern would turn the weekly notice into the 5h one whenever both lines are on screen.
      {
        pattern: /less\s+than\s+(\d+)\s*%\s+of\s+your\s+(5h)\s+limit/i,
        type: "quota",
        action: "notify",
        message: "Codex usage limit running low",
        quotaAdvisory: true,
        formatMessage: (m) => `Codex ${m[2].toLowerCase()} limit: less than ${m[1]}% left`,
        notice: (m) => (m ? quotaLowLine(m[2]!, m[1]!) : quotaLine("Codex", "usage")),
      },
    ];
  }

  getStartupDialogs(): StartupDialog[] {
    const trustHold = this.trustHoldDialog();
    return [
      this.precautionHoldDialog(),
      this.autoTrustDialog(),
      trustHold,
      this.updatePickerDialog(),
      this.rateSwitchPickerDialog(),
      ...this.sessionHoldDialogs(),
      this.policyRecourseHoldDialog(),
      this.hooksReviewHoldDialog(),
      this.unknownSelectionHoldDialog(),
    ];
  }

  /**
   * #984: session-selection screens only a human may answer. Held (never
   * keyed) so the delivery gate keeps messages queued and dialog_parked tells
   * the operator; listed before the generic selection hold for a clear notice.
   */
  private sessionHoldDialogs(): RuntimeDialog[] {
    return [
      {
        pattern: /This conversation is open in another app/,
        keys: [],
        description: "Codex session is open in another process (thread lock) — close the other one and press r, or fork manually",
        holdOnly: true,
        blocksDelivery: true,
        inputBlocked: true,
        remoteCard: codexSelectionCard,
        isActive: codexSessionLockVisible,
      },
      {
        pattern: /Working directory · resume/,
        keys: [],
        description: "Codex resume selected a session from another directory (sibling git worktree) — needs a human choice",
        holdOnly: true,
        blocksDelivery: true,
        inputBlocked: true,
        remoteCard: codexSelectionCard,
        isActive: codexResumeCwdPickerVisible,
      },
    ];
  }

  /**
   * The user's decision (hmsg-53600a2c): codex's folder-trust prompt in an AgEnD session is always answered Trust — the
   * workspace is the agent's own, whatever preTrust covered (preTrust stays, so the prompt rarely shows at all). Enter,
   * only with the cursor on "Trust and continue" among the known options (trustCursor); any other layout or row is
   * held (trustHoldDialog). It trusts the folder only: per-action approvals are separate dialogs and are not touched.
   */
  private autoTrustDialog(): RuntimeDialog {
    return {
      pattern: /^\s*Trust this folder\?/m,
      keys: ["Enter"],
      description: "Codex folder trust — trusting the agent's own folder",
      blocksDelivery: true,
      inputBlocked: true,
      autoResolutionKey: "codex-folder-auto-trust",
      // One Enter per prompt (claimed, then checked): a prompt still up after it is held, never pressed again (#2896 review).
      verifyAfterKeys: true,
      // M-5362 (the user's decision, hmsg-07aa3ede): every agent's folder, the home folder and a repository root there included.
      isActive: pane => codexTrustPromptState(pane).trustCursor,
      answerDetail: pane => ({ autoTrusted: true, ...this.trustPaneFields(pane) }),
    };
  }

  private trustHoldDialog(): RuntimeDialog {
    return {
      pattern: /^\s*(?:Folder access|Trust this folder\?|Do you trust the files in this folder\?)/im,
      keys: [],
      description: "Codex folder trust needs human confirmation",
      holdOnly: true,
      blocksDelivery: true,
      inputBlocked: true,
      isActive: codexTrustVariantActive,
      remoteCard: codexSelectionCard,
      heldReason: pane => this.trustHoldReason(pane),
    };
  }

  /**
   * #1008: the rate-limit model-switch picker parked unattended instances (it
   * waits forever and its default option changes the model). Prevention is
   * `notice.hide_rate_limit_model_nudge` (hideRateLimitModelNudge — real and
   * effective on 0.157.1 and 0.159.2, verified live); this is the answer for a
   * picker that appears anyway (config not applied, a CLI that moved the key).
   *
   * Escape, not a navigated Enter: it selects nothing, so it can never take
   * option 1 (switch model) or option 3 (writes "never show again" into the
   * config). Deliberately not one-shot: if the picker swallowed the key it is
   * simply sent again on the next poll, and a repeated Escape is harmless.
   */
  private rateSwitchPickerDialog(): RuntimeDialog {
    return {
      // Documentation only: Daemon.dialogMatches uses isActive INSTEAD of this
      // pattern, so it filters nothing here — the structural check below is the
      // whole decision, and ordinary prose about the picker fails it. The words
      // are the picker's own, kept so a reader can find the screen from the log.
      pattern: /Keep current model \(never show again\)/,
      keys: ["Escape"],
      description: "Codex rate-limit model-switch picker — Escape keeps the current model",
      blocksDelivery: true,
      inputBlocked: true,
      isActive: codexRateSwitchPickerVisible,
    };
  }

  private updatePickerDialog(): RuntimeDialog {
    return {
      // Defense in depth for config written by older AgEnD versions or a Codex
      // regression. Match the release URL as well as the banner so ordinary
      // agent prose cannot trigger a keypress.
      // `Update available!` up to 0.153-era layouts, `Update available · <from> → <to>` since (M-4286).
      pattern: /Update available(?:!| · )[\s\S]{0,200}Release notes: https:\/\/github\.com\/openai\/codex\/releases/m,
      keys: ["Escape"],
      description: "Codex startup update-available picker",
      // A delivery must never land on this screen. Its selected option is
      // `› 1. Update now (runs … curl … | sh)` — the same `›` the input row
      // uses — so an Enter here runs an installer instead of sending a message.
      // The runtime dismisser presses Escape, but it only polls every few
      // seconds and a delivery can arrive first (hit live on codex-cli 0.153.4,
      // which parks on this picker for as long as nobody answers it).
      blocksDelivery: true,
      // Daemon.dialogMatches uses isActive INSTEAD OF pattern when present.
      // Check the complete current picker here; a different Enter-only menu
      // must never receive this automatic Escape key.
      isActive: codexUpdatePickerVisible,
    };
  }

  private usageLimitLunaReserveDialog(): RuntimeDialog {
    // The real codex usage-limit dialog states codex has ALREADY switched to
    // Luna Reserve and labels Escape as "continue working". Pressing Escape via
    // sendSpecialKey is the ONLY safe key:
    //
    //   • Escape is sent via sendSpecialKey — never via pasteText (which adds
    //     an implicit bracketed-paste Enter that could confirm the highlighted
    //     server action: Upgrade, Reset usage, Add Credits, …).
    //   • A digit selects its row at once, and pasted its implicit Enter would
    //     confirm whatever it landed on. This path is explicitly NOT used.
    //
    // verifyAfterKeys: true — confirm the menu is gone after Escape.
    // No confirmBeforeEnter / keysAfterConfirm: Escape needs no confirm gate.
    return {
      pattern: /Press enter to confirm or esc to continue working/i,
      keys: ["Escape"],
      description: "Codex usage limit — pressing Escape to continue with Luna Reserve",
      blocksDelivery: true,
      inputBlocked: true,
      isActive: codexUsageLimitMenuVisible,
      verifyAfterKeys: true,
      autoResolutionKey: "codex-usage-limit-luna-reserve",
      postDismissNotice: {
        text: t("inst.codex_usage_limit_luna_reserve", ""),  // instance name injected by daemon
        label: "codex-usage-limit-selected",
      },
    };
  }

  private workspaceLimitPromptDialog(): RuntimeDialog {
    // Escape via sendSpecialKey, the same as the Luna Reserve menu: never a paste
    // (its implicit Enter would confirm the cursor's row) and never "y". The error
    // row codex printed above the prompt stays, and the quota pause takes it from
    // there: one notice, no parked dialog.
    return {
      pattern: /^\s*enter select\s*[·•]\s*esc back\s*$/im,
      keys: ["Escape"],
      description: "Codex workspace limit prompt — pressing Escape (never asking the owner)",
      blocksDelivery: true,
      inputBlocked: true,
      isActive: codexWorkspaceLimitPromptVisible,
      verifyAfterKeys: true,
      autoResolutionKey: "codex-workspace-limit-prompt",
      answeredByAgend: true,
      marksLiveIncident: true,
    };
  }

  private precautionHoldDialog(): RuntimeDialog {
    return {
      pattern: /Chat (?:paused|stopped) as a precaution|What we detected/,
      description: "Codex paused this chat for a safety review — owner decision required",
      keys: [], holdOnly: true, blocksDelivery: true, inputBlocked: true, humanOnly: true,
      interactionKind: "safety_review",
      isActive: pane => codexPrecaution(pane) !== null,
      requestIdentity: pane => codexPrecaution(pane)?.card.identity ?? "unknown",
      remoteCard: pane => codexPrecaution(pane)?.card ?? null,
    };
  }

  private policyRecourseHoldDialog(): RuntimeDialog {
    return {
      pattern: /You can choose a rewrite to start a new chat/,
      description: t("codex.policy_recourse.reason"),
      keys: [], holdOnly: true, blocksDelivery: true, inputBlocked: true, humanOnly: true,
      interactionKind: "policy_recourse",
      isActive: codexPolicyRecourseVisible,
      // The binding includes every actual label; changed suggestions retire old answer buttons.
      requestIdentity: pane => codexPolicyRecourseCard(pane)?.identity ?? null,
      remoteCard: codexPolicyRecourseCard,
    };
  }

  /**
   * M-4272: "Hooks need review" — a hook Codex would run that no record trusts here: new or changed in the person's
   * settings, a project's hooks, or trust carryHookTrust could not carry (Windows, a skipped record). Held, never
   * answered: reviewing is the person's, in their own Codex; the notice does not promise a restart clears it. Ahead of
   * the generic selection hold so the notice says what to do.
   */
  private hooksReviewHoldDialog(): RuntimeDialog {
    return {
      pattern: /^\s*Hooks need review\s*$/m,
      keys: [],
      description: "Codex hooks need review — reviewed in the person's own Codex, then a restart",
      holdOnly: true,
      blocksDelivery: true,
      inputBlocked: true,
      humanOnly: true,
      parkedAdvice: "codex-hooks-review",
      isActive: pane => codexUnknownSelectionVisible(pane) && /^\s*Hooks need review\s*$/m.test(pane)
        && /^\s*(?:[›❯>]\s+)?\d+\.\s+Trust all and continue\s*$/m.test(pane),
    };
  }

  private unknownSelectionHoldDialog(): RuntimeDialog {
    return {
      pattern: /^\s*[›❯>]\s+\S/m,
      keys: [],
      description: "Codex interactive selection needs human input",
      holdOnly: true,
      blocksDelivery: true,
      inputBlocked: true,
      remoteCard: codexSelectionCard,
      isActive: codexUnknownSelectionVisible,
    };
  }

  getRuntimeDialogs(): RuntimeDialog[] {
    return [
      this.precautionHoldDialog(),
      this.autoTrustDialog(),
      this.trustHoldDialog(),
      this.rateSwitchPickerDialog(),
      {
        // Codex 0.156 may change the wording/order of this credit-cost choice.
        // Never navigate it by position: a moved option could switch to a
        // more expensive model. A live picker holds delivery and notifies a
        // human; old transcript mentions are excluded by the tail matcher.
        pattern: /(?:Approaching rate limits|Switch to [^\r\n]{1,120} for lower credit usage\?)/i,
        keys: [],
        description: "Codex rate limit model switch dialog needs human choice",
        holdOnly: true,
        blocksDelivery: true,
        inputBlocked: true,
        remoteCard: codexSelectionCard,
        isActive: codexRateSwitchVisible,
      },
      this.updatePickerDialog(),
      this.usageLimitLunaReserveDialog(),
      this.workspaceLimitPromptDialog(),
      ...this.sessionHoldDialogs(),
      this.policyRecourseHoldDialog(),
      this.hooksReviewHoldDialog(),
      this.unknownSelectionHoldDialog(),
    ];
  }

  getInputUnavailableTransients(): InputUnavailableTransient[] {
    return [{
      pattern: /(?:^|\n)\s*Resuming session…\s*(?:\n|$)/,
      description: "Codex session resume in progress",
      isActive: (pane: string) => {
        const rows = codexPaneRows(pane);
        return codexBoxedResumeLoading(rows) || codexUnboxedResumeLoading(rows);
      },
    }];
  }

  /** Only a resume paints "Resuming session…"; a fresh launch never does. */
  launchMayShowInputTransient(): boolean {
    return this.paneDetectorContext?.launchMayResume() ?? this.lastLaunchResumes;
  }

  getQuitCommand(): string { return "/quit"; }

  getCompactCommand(): string { return "/compact"; }
  getClearCommand(): string { return "/clear"; }

  getCancelKey(): string { return "Escape"; }
}

export class CodexBackend extends CodexPaneDetectors implements CliBackend {
  private binaryPath: string;
  private readonly sharedCodexHome: string;
  private readonly isolatedCodexHome: string;
  /** Which subscription this instance runs on, or null for the shared login. */
  private credentialProfile: string | null = null;
  /** Set only after preTrust wrote and read back this instance's private config. */
  private authorizedTrust: { cwd: string; root: string } | null = null;
  /** Set by buildCommand when the resume plan fell back; read once by the daemon. */
  private launchWarning: string | null = null;
  private resumedRollout: CodexTranscriptLocation["resumed"] = null;
  workingSessionId(): string | null { return this.resumedRollout?.id ?? null; }

  emptyRecoveryInput(pane: string, sessionId: string | null): boolean {
    if (!this.isPeriodicRedrawIdlePane(pane) || this.getQueuedInputMarker()?.test(pane)) return false;
    // No known session (`resume --last`): the launch record already decided whose conversation this is (M-5325).
    const visible = this.readRawPasteSession(pane);
    return !sessionId || !visible || visible.sessionId === sessionId;
  }

  codexTranscriptLocation() {
    return { sessionsDir: join(this.isolatedCodexHome, "sessions"), resumed: this.resumedRollout };
  }

  private quotaReplay: ReturnType<typeof snapshotCodexQuotaHistory> = null;
  quotaReplayHistory(): ReturnType<typeof snapshotCodexQuotaHistory> { return this.quotaReplay; }
  /** Set by writeConfig when the status_line could not be made verifiable (#931). */
  private statusLineWarning: string | null = null;
  /** #2357: set by buildCommand when the codex being launched lacks a package companion (codex-code-mode-host). */
  private packageWarning: string | null = null;

  constructor(private instanceDir: string) {
    super();
    this.binaryPath = resolveBinary("codex");
    this.sharedCodexHome = resolve(process.env.CODEX_HOME?.trim() || join(homedir(), ".codex"));
    this.isolatedCodexHome = CodexBackend.resolveShortHome(instanceDir);
  }

  /**
   * Compute and (on first call for an existing instance) migrate to a SHORT
   * persistent CODEX_HOME under `~/.agend/cx/<8-char-hash>/`.
   *
   * Background (#953): codex 0.157.0 added `app-server-control.sock` under
   * CODEX_HOME. For instances with long `-t<topic_id>` suffixes the full path
   * exceeds the Unix socket SUN_LEN (~107 chars). codex canonicalises the path
   * before binding the socket, so a symlink workaround does not help — the real
   * path must be short.
   *
   * Migration steps (each is idempotent; half-completed states self-heal):
   *  1. If shortHome does not exist AND legacyHome is a real directory (not a
   *     symlink) → atomic renameSync. On EXDEV or any other error, fall back
   *     safely: keep using the legacy long path (instance can still start, just
   *     without the short-path fix).
   *  2. If shortHome exists but legacyHome is missing → recreate the backward-
   *     compat symlink (self-heal for rename-succeeded-but-symlink-failed crash).
   *  3. If both shortHome and legacyHome (as symlink) exist → nothing to do.
   *  4. New instance (no legacyHome) → create shortHome directly.
   *
   * Fail-safe guarantee: migration failure must never make the instance worse.
   * The caller always receives a valid path it can use as CODEX_HOME.
   */
  /** Exposed for fleet-manager to delete the short home on instance removal. */
  static shortHomeFor(instanceDir: string): string {
    return codexShortHomeFor(instanceDir);
  }

  private static resolveShortHome(instanceDir: string): string {
    const shortHome = CodexBackend.shortHomeFor(instanceDir);
    const shortBase = join(getAgendHome(), "cx");
    const canonical = resolve(instanceDir);
    const legacyHome = resolve(instanceDir, "codex-home");

    // Only migrate/create when the instance directory itself exists.
    // Constructing CodexBackend for a non-existent dir (cli-env probes, test
    // backends that never ran) must not litter ~/.agend/cx/ with orphan dirs.
    if (!existsSync(canonical)) return shortHome;

    const legacyExists = existsSync(legacyHome);
    const legacyIsRealDir = legacyExists && !lstatSync(legacyHome).isSymbolicLink();
    const shortExists = existsSync(shortHome);

    if (!shortExists) {
      mkdirSync(shortBase, { recursive: true, mode: 0o700 });
      if (legacyIsRealDir) {
        // Attempt atomic rename. Requires same device; fails with EXDEV otherwise.
        try {
          renameSync(legacyHome, shortHome);
          // Log the one-time migration for observability.
          try {
            const logPath = join(shortBase, `${shortHome.split("/").at(-1)}.migrated`);
            writeFileSync(logPath, `${new Date().toISOString()} migrated from ${legacyHome}\n`);
          } catch { /* log failure is non-fatal */ }
        } catch (err) {
          // EXDEV (cross-device) or any other rename failure → fail-safe:
          // fall back to the legacy long path so the instance still works.
          // The socket-length bug persists for this instance but no data is lost.
          const code = (err as NodeJS.ErrnoException).code ?? "unknown";
          try {
            const warnPath = join(shortBase, `${shortHome.split("/").at(-1)}.migration-failed`);
            writeFileSync(warnPath,
              `${new Date().toISOString()} rename failed (${code}): ${(err as Error).message}\n`
              + `legacy path remains in use: ${legacyHome}\n`);
          } catch { /* warn log failure is also non-fatal */ }
          // Return legacy long path so the instance starts (socket may still fail
          // on 0.157.0 for long names, but no data is lost or corrupted).
          return legacyHome;
        }
      } else if (!legacyExists) {
        // New instance — no data to migrate.
        mkdirSync(shortHome, { recursive: true, mode: 0o700 });
      }
      // If legacyExists but is already a symlink: shortHome was deleted externally
      // while the symlink still points to it. Re-create shortHome as a fresh dir.
      if (!existsSync(shortHome)) {
        mkdirSync(shortHome, { recursive: true, mode: 0o700 });
      }
    }

    // Backward-compat symlink: instanceDir/codex-home → shortHome.
    // Also serves as self-heal: if a previous run renamed successfully but
    // crashed before creating the symlink, we recreate it here.
    if (!legacyExists || legacyIsRealDir) {
      // legacyIsRealDir means rename just happened (now shortHome exists, legacyHome gone).
      // !legacyExists means new instance or symlink was deleted — create it.
      try { symlinkSync(shortHome, legacyHome); } catch { /* race or already exists */ }
    }

    return shortHome;
  }

  readRawPasteSession(pane: string): { sessionId: string; sessionsDir: string } | null {
    if (!this.isDeliveryInputReadyPane(pane)) return null;
    const rows = codexPaneRows(pane);
    while (rows.length && !rows.at(-1)!.trim()) rows.pop();
    stripCodexPassiveHintRow(rows);
    // Full first item and a complete numeric Context item. Truncation is readiness chrome, never ownership proof.
    const match = rows.at(-1)?.match(/^[ \t]*([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})[ \t]+·[ \t]+Context[ \t]+(?:100|[0-9]{1,2})%[ \t]+(?:left|used)(?=[ \t]*$|[ \t]+·|[ \t]{2,})/i);
    return match ? { sessionId: match[1].toLowerCase(), sessionsDir: join(this.isolatedCodexHome, "sessions") } : null;
  }

  /**
   * The row codex paints for input it has taken into its own queue instead of
   * submitting: `↳ <message>` under "Messages to be submitted after next tool
   * call (press esc to interrupt and send immediately)".
   */
  getQueuedInputMarker(): RegExp | null {
    return /↳/;
  }

  /** #1811: what the last launch left out and why — the Log tab and daemon.log, never a channel. */
  private quietLaunchNotes: string[] = [];
  /** S-341: the servers this launch switches off for "Only AgEnD connectors". */
  private connectorsOnlyOff: string[] = [];
  /**
   * S-341 "Only AgEnD connectors": Codex merges several layers (user, profile, trusted project `.codex/config.toml`,
   * managed requirements, plugins), so the private config alone cannot promise anything. Ask Codex itself, with this
   * launch's home and folder, which servers it would load (`codex mcp list --json`), switch every other one off with a
   * `-c mcp_servers.<name>.enabled=false` override, and ask again with those overrides: active only when nothing else
   * is left on. A list that cannot be read is "not verified", never a failed launch.
   */
  async checkOnlyAgendConnectors(config: CliBackendConfig, cwd: string): Promise<ConnectorsOnlyStatus> {
    this.connectorsOnlyOff = [];
    // AgEnD's servers under the keys renderMcpServer gives them in Codex's config.
    const ours = new Set(Object.keys(config.mcpServers).map(name => codexAgendServerKey(name, config.instanceName)));
    const list = async (overrides: string[]) => {
      try {
        const { stdout } = await execFileAsync(this.binaryPath, ["mcp", "list", "--json", ...overrides], {
          cwd, env: { ...process.env, CODEX_HOME: this.isolatedCodexHome }, timeout: CONNECTORS_ONLY_LIST_TIMEOUT_MS, maxBuffer: 4 * 1024 * 1024,
        });
        return codexListedServers(String(stdout));
      } catch { return null; }
    };
    const unread = "AgEnD could not read Codex's server list at this launch.";
    const first = await list([]);
    if (!first) return connectorsOnlyStatus("codex", "not-verified", { detail: unread });
    const others = first.enabled.filter(name => !ours.has(name));
    if (!others.length) return connectorsOnlyStatus("codex", "active");
    const second = await list(others.flatMap(name => ["-c", `${codexServerKey(name)}.enabled=false`]));
    if (!second) return connectorsOnlyStatus("codex", "not-verified", { detail: unread });
    const still = second.enabled.filter(name => !ours.has(name));
    this.connectorsOnlyOff = others;
    return still.length
      ? connectorsOnlyStatus("codex", "partly", { stillLoads: still, leftOut: others.filter(name => !still.includes(name)), detail: "added by a Codex layer AgEnD cannot switch off" })
      : connectorsOnlyStatus("codex", "active", { leftOut: others });
  }
  consumeQuietLaunchNotes(): string[] { const notes = this.quietLaunchNotes; this.quietLaunchNotes = []; return notes; }

  /** M-5996: Codex's own words for a saved session that is not there (its program text, 0.180.0; seen live with #2963). */
  resumeMissingPattern(): RegExp { return /No saved session found with ID\s+[0-9a-f]{8}-[0-9a-f-]{27}\./; }

  buildCommand(config: CliBackendConfig): string {
    this.resumedRollout = null;
    this.lastKnownModel = config.model?.trim() || null;
    this.credentialProfile = this.readProfile(config);
    // #2886: `--full-auto` is gone from codex (no supported version, 0.155 on, accepts it: the instance never started);
    // spelled out, it was a workspace-write sandbox that asks for approval on request.
    // M-4286: an AgEnD instance that asks for approval asks the person. Codex keeps a thread's approvals reviewer and a
    // resume brings it back (a thread once set to "Approve for me" resumed with automatic review on 0.174 and 0.175
    // alike), and 0.175 documents `auto_review` as the default for eligible OpenAI sessions. Pin the human reviewer on
    // every launch, fresh and resume; /new takes the same launch value. A managed requirement that forbids `user` still
    // wins (codex keeps its own choice, measured: no launch failure). Bypass never consults a reviewer.
    const approvalFlag = config.skipPermissions !== false
      ? "--dangerously-bypass-approvals-and-sandbox"
      : `--sandbox workspace-write --ask-for-approval on-request -c ${shellQuote(CODEX_HUMAN_REVIEWER)}`;

    // #984: never trust `codex resume --last` to pick this instance's session.
    // Codex 0.157 scopes it to the git REPOSITORY, so in a worktree it resumes
    // the newest session of any sibling worktree (a lock screen while that
    // instance lives, a silent hijack otherwise), and a new instance in a
    // shared repo does not start fresh. Resume the exact-cwd thread from the
    // shared state DB instead; `--last` is only the fallback for an unreadable
    // DB when no other Codex instance shares the repository.
    let cmd: string;
    this.launchWarning = null;
    this.lastLaunchResumes = false;
    this.quotaReplay = null;
    // #2357: read-only (codex is never run here); a launch is not held for it — the operator is told once per launch.
    this.packageWarning = codexPackageWarning(this.binaryPath);
    const retainedGeneral = selectedGeneralHostSession(this.instanceDir, config.instanceName, "codex", config.workingDirectory);
    if (retainedGeneral) {
      const check = checkResumeId(join(this.isolatedCodexHome, "sessions"), config.workingDirectory, retainedGeneral);
      if (!check.ok) throw new ResumeBlockedError(t("general_location.start_failed"), t("general_location.start_failed"));
      this.lastLaunchResumes = true;
      this.resumedRollout = check.rollout;
      this.quotaReplay = snapshotCodexQuotaHistory(check.rollout.path);
      cmd = `${this.binaryPath} resume ${shellQuote(retainedGeneral)} ${approvalFlag}`;
    } else if (config.skipResume) {
      cmd = `${this.binaryPath} ${approvalFlag}`;
    } else {
      const resumeBy = (id: string, why: string, bytes: number | null, path: string): string => {
        this.lastLaunchResumes = true;
        this.resumedRollout = { path, id };
        this.quotaReplay = snapshotCodexQuotaHistory(path);
        this.writeResumeAttempt(id);
        const large = bytes !== null && bytes > CODEX_RESUME_LARGE_BYTES ? ` ${t("codex.resume_large", String(Math.round(bytes / (1024 * 1024))))}` : "";
        this.launchWarning = why + large;
        return `${this.binaryPath} resume ${shellQuote(id)} ${approvalFlag}`;
      };
      const sessionsDir = join(this.isolatedCodexHome, "sessions");
      // M-2266: the previous launch was told to resume a conversation by id. Codex records a thread as it opens it,
      // so a resume that did not take (codex exited with "No saved session found…") left no row: this launch starts
      // fresh, once, and says so. A database that cannot be read proves nothing, and planning goes on as usual.
      // A new one-shot ask comes first: it is the person's explicit choice for this launch.
      const oneShot = this.takeResumeNext();
      const attempt = this.takeResumeAttempt();
      const failed = !oneShot && attempt !== null && codexThreadRowExists(this.stateDbPath(), attempt) === false;
      if (failed) {
        // Remembered, so the auto-resume never picks this conversation again on a later launch.
        this.rememberFailedResume(attempt!);
        cmd = `${this.binaryPath} ${approvalFlag}`;
        this.launchWarning = t("codex.resume_failed", config.workingDirectory, attempt!);
      } else if (oneShot) {
        // M-2266: validated when it was asked for (restart_instance); checked again now, as the rollout may have moved.
        const check = checkResumeId(sessionsDir, config.workingDirectory, oneShot.id);
        if (check.ok) cmd = resumeBy(check.rollout.id, t("codex.resume_oneshot", config.workingDirectory, check.rollout.id), check.rollout.bytes, check.rollout.path);
        else if (oneShot.only) {   // back after a change that failed: its own conversation or a new one, with the whole handover
          cmd = `${this.binaryPath} ${approvalFlag}`;
          this.launchWarning = t("codex.resume_failed", config.workingDirectory, oneShot.id);
        } else {
          cmd = this.plannedCommand(config, approvalFlag, sessionsDir, resumeBy);
          this.launchWarning = [t("codex.resume_oneshot_invalid", config.workingDirectory, oneShot.id, check.reason), this.launchWarning].filter(Boolean).join("\n");
        }
      } else {
        cmd = this.plannedCommand(config, approvalFlag, sessionsDir, resumeBy);
      }
    }
    if (config.model) {
      const model = validateModel(config.model);
      warnIfModelMismatch("codex", model);
      cmd += ` -c ${shellQuote(`model="${model}"`)}`;
    }
    if (config.backendOptions?.provider) {
      const provider = validateProvider(String(config.backendOptions.provider));
      cmd += ` -c ${shellQuote(`model_provider="${provider}"`)}`;
    }
    // #1811/M-4438: use the model's levels, or the menu defaults for an unlisted explicit model. Otherwise
    // a quiet note. That model is proven from the command line or the config files codex reads (#1813 review).
    const runs = resolveCodexLaunchModel({
      isolatedHome: this.isolatedCodexHome, sharedHome: this.sharedCodexHome,
      model: config.model, workingDirectory: config.workingDirectory,
    });
    const effort = codexEffort(config.effort, runs.proven
      ? readCodexModelEffortLevels({ isolatedHome: this.isolatedCodexHome, sharedHome: this.sharedCodexHome, model: runs.model,
          fallbackForMissingModel: !!config.model && !config.backendOptions?.provider })
      : { model: runs.model, levels: null, unproven: true });
    if (effort.arg) cmd += effort.arg;
    // M-2446: the per-agent speed (codex-speed.ts) — Fast only where the running model's catalog entry offers it.
    const speed = codexSpeed(config.backendOptions?.speed, runs.proven
      ? readCodexModelServiceTiers({ isolatedHome: this.isolatedCodexHome, sharedHome: this.sharedCodexHome, model: runs.model })
      : { model: runs.model, tiers: null, unproven: true });
    if (speed.arg) cmd += speed.arg;
    this.quietLaunchNotes = [effort.note, speed.note].filter((n): n is string => !!n);
    // AgEnD instances are unattended processes: an interactive self-update
    // picker blocks delivery and must never be enabled by a copied global or
    // managed config layer. Keep this last so the CLI override is authoritative.
    // Both observed Codex 0.155.0 and 0.156.1 support this launch flag. Pin
    // the initial layout so a user/global fullscreen preference cannot make a
    // header-only pane look ready. A later unknown layout still fails closed.
    // S-341 "Only AgEnD connectors": every other server Codex would load, from any of its layers, is switched off for
    // this launch (checkOnlyAgendConnectors found them and proved the overrides take).
    if (config.onlyAgendConnectors) for (const name of this.connectorsOnlyOff) cmd += ` -c ${shellQuote(`${codexServerKey(name)}.enabled=false`)}`;
    cmd += " -c check_for_update_on_startup=false --no-alt-screen";
    // codex 0.159's opt-in `instant_interrupt` makes new input steer the
    // running response instead of queueing behind it, which AgEnD's delivery
    // and queued-input (↳) handling assume. Keep it off whatever a user or
    // global config says. Codex before 0.159 ignores the key with a startup
    // warning ("`features.instant_interrupt` is ignored"); nothing else.
    cmd += " -c features.instant_interrupt=false";
    // M-5929: no automatic install of an MCP server that a skill names. Only for launches without approvals: with them,
    // Codex asks the person first, and this switch would take that question away. Keep it with the overrides above: on its
    // own it makes Codex stop at a question at start (measured on 0.180).
    if (config.skipPermissions !== false) cmd += " -c features.skill_mcp_dependency_install=false";
    // CODEX_HOME is the only Codex-supported way to isolate the complete base
    // config. A profile only layers over the shared config and would therefore
    // still load every globally registered AgEnD MCP server.
    return `CODEX_HOME=${shellQuote(this.isolatedCodexHome)} ${cmd}`;
  }

  writeConfig(config: CliBackendConfig): void {
    this.authorizedTrust = null;
    // Set before the home is prepared: which login this instance gets is a
    // property of the home, and the home is built here.
    this.credentialProfile = this.readProfile(config);
    this.prepareIsolatedHome();
    this.cleanSharedConfig();

    // Copy all user settings but no AgEnD MCP entries into a private base
    // config, then append only this instance's server(s). Each instance writes
    // a distinct file, eliminating the old concurrent global-config race.
    let content = "";
    try {
      content = stripAgendMcpTables(readFileSync(join(this.sharedCodexHome, "config.toml"), "utf-8"));
    } catch { /* a first-time Codex user may have no global config */ }
    if (content && !content.endsWith("\n")) content += "\n";
    for (const [name, entry] of Object.entries(config.mcpServers)) {
      content += `\n${renderMcpServer(name, entry, config.instanceName)}`;
    }
    content = this.carryHookTrust(content);
    atomicWritePrivate(join(this.isolatedCodexHome, "config.toml"), content);

    this.enableContextStatusLine();
    this.disableStartupUpdateCheck();
    this.hideRateLimitModelNudge();
    // Last, so the other edits never land inside the appended hook tables.
    this.installDangerGuard();

    // Write fleet instructions into AGENTS.md (additive via marker block)
    if (config.instructions) {
      try {
        const agentsMd = join(config.workingDirectory, "AGENTS.md");
        appendWithMarker(agentsMd, config.instanceName, config.instructions);
        // Warn if file exceeds Codex's project_doc_max_bytes limit
        try {
          const size = statSync(agentsMd).size;
          if (size > CODEX_PROJECT_DOC_MAX_BYTES) {
            console.warn(`[agend] AGENTS.md is ${size} bytes, exceeds Codex limit of ${CODEX_PROJECT_DOC_MAX_BYTES} — instructions may be truncated`);
          }
        } catch { /* stat failed — skip size check */ }
      } catch { /* best effort */ }
    }
  }

  /**
   * Stop Codex opening its "Update available!" picker when an instance starts.
   *
   * That dialog owns the input loop until someone answers it, so after a fleet
   * restart every Codex instance sat waiting on a keypress nobody was going to
   * send. AgEnD then reported it as a stuck pane, which is true but unhelpful.
   *
   * `check_for_update_on_startup = false` is Codex's own config key (verified in
   * the binary), so this prevents the prompt rather than racing to dismiss it.
   * There is no CLI flag for it — `codex update` is a subcommand, not a switch.
   *
   * Placement matters: this is a TOP-LEVEL key, so it has to go above the first
   * `[section]` header or TOML would read it as belonging to that section. And a
   * AgEnD's isolated home is unattended, so an inherited `true` is replaced
   * rather than preserved. TOML rejects duplicate keys, so replace in place.
   */
  private disableStartupUpdateCheck(): void {
    const configPath = join(this.isolatedCodexHome, "config.toml");
    let content = "";
    try { content = readFileSync(configPath, "utf-8"); } catch { return; }

    const existing = /^\s*check_for_update_on_startup\s*=\s*(?:true|false)\s*(?:#.*)?$/m;
    if (existing.test(content)) {
      const updated = content.replace(existing, "check_for_update_on_startup = false");
      if (updated !== content) {
        try { atomicWritePrivate(configPath, updated); } catch { /* best effort */ }
      }
      return;
    }

    const LINE = "check_for_update_on_startup = false\n";
    const firstSection = content.search(/^\s*\[/m);
    const updated = firstSection === -1
      ? (content.length && !content.endsWith("\n") ? `${content}\n${LINE}` : `${content}${LINE}`)
      : `${content.slice(0, firstSection)}${LINE}${content.slice(firstSection)}`;
    try { atomicWritePrivate(configPath, updated); } catch { /* best effort */ }
  }

  /**
   * M-4272: the person's own hook trust from ~/.codex, re-keyed to this home's paths (see codex-hook-trust.ts), so a
   * hook they trusted does not stop every launch on "Hooks need review". Never throws; skips are logged.
   */
  private carryHookTrust(content: string, platform: NodeJS.Platform = process.platform): string {
    try {
      // The keys hold resolved paths as Codex spells them; on Windows that spelling is not verified yet.
      if (platform === "win32") return content;
      const real = (p: string) => { try { return realpathSync(p); } catch { return p; } };
      const shared = this.sharedCodexHome, home = real(this.isolatedCodexHome);
      const paths = (file: string) => [...new Set([join(shared, file), join(real(shared), file)])];
      let configHooks: unknown;
      try { configHooks = (parseToml(content) as Record<string, unknown>).hooks; } catch { /* withCarriedHookTrust reports it */ }
      const sources: HookSource[] = [{ sharedPaths: paths("config.toml"), instancePath: join(home, "config.toml"), hooks: configHooks }];
      // hooks.json only when this home's file is the person's (the link prepareIsolatedHome made), so the hooks match.
      const sharedJson = join(shared, "hooks.json"), ownJson = join(this.isolatedCodexHome, "hooks.json");
      if (existsSync(sharedJson) && existsSync(ownJson) && real(sharedJson) === real(ownJson)) {
        try {
          const parsed = JSON.parse(readFileSync(sharedJson, "utf-8")) as { hooks?: unknown };
          sources.push({ sharedPaths: paths("hooks.json"), instancePath: join(home, "hooks.json"), hooks: parsed?.hooks });
        } catch { console.warn("[agend] Codex hook trust: ~/.codex/hooks.json does not parse; its trust is not carried"); }
      }
      const result = withCarriedHookTrust(content, sources);
      if (result.skipped.length) console.warn(`[agend] Codex hook trust not carried: ${result.skipped.join("; ").slice(0, 400)}`);
      return result.content;
    } catch (e) {
      console.warn(`[agend] Codex hook trust not carried: ${String((e as Error)?.message ?? e).slice(0, 200)}`);
      return content;
    }
  }

  /**
   * M-4271: AgEnD's dangerous-command guard as a trusted PreToolUse hook, in this instance's config.toml only
   * (see codex-danger-guard.ts). Never throws: when it can't be added, the instance starts without it and
   * danger-guard.log says why.
   */
  private installDangerGuard(platform: NodeJS.Platform = process.platform): void {
    try {
      // The trust key holds the resolved config path as Codex spells it; on Windows that spelling is not verified yet.
      if (platform === "win32") { logDangerGuard(this.instanceDir, "not installed: not verified on Windows yet"); return; }
      const command = writeDangerGuardScript(this.instanceDir);
      if (!command) return;
      const configPath = join(this.isolatedCodexHome, "config.toml");
      // writeConfig has just written this file: if it can't be read back, leave it as it is rather than replace it.
      let content: string;
      try { content = readFileSync(configPath, "utf-8"); } catch (e) {
        logDangerGuard(this.instanceDir, `not installed: config.toml could not be read (${String((e as Error)?.message ?? e).slice(0, 200)})`);
        return;
      }
      // Codex names the hook by its config file's path under the resolved CODEX_HOME.
      let home = this.isolatedCodexHome;
      try { home = realpathSync(home); } catch { /* use it as given */ }
      const result = withCodexDangerGuard(content, join(home, "config.toml"), command);
      if ("skipped" in result) { logDangerGuard(this.instanceDir, `not installed: ${result.skipped}`); return; }
      atomicWritePrivate(configPath, result.content);
    } catch (e) {
      logDangerGuard(this.instanceDir, `not installed: ${String((e as Error)?.message ?? e).slice(0, 200)}`);
    }
  }

  /**
   * Suppress Codex's rate-limit model-switch reminder for unattended instances.
   * Codex documents this as `notice.hide_rate_limit_model_nudge` (a boolean in
   * the `[notice]` table). This changes only the per-instance config; the
   * runtime holdOnly dialog remains as defense-in-depth for older or changed
   * CLI behavior. No model option is selected automatically.
   */
  private hideRateLimitModelNudge(): void {
    const configPath = join(this.isolatedCodexHome, "config.toml");
    let content = "";
    try { content = readFileSync(configPath, "utf-8"); } catch { return; }

    const updated = setTomlTableBoolean(content, "notice", "hide_rate_limit_model_nudge");
    if (updated !== content) {
      try { atomicWritePrivate(configPath, updated); } catch { /* best effort */ }
    }
  }

  /**
   * Private footer: full thread UUID first, Context next, then the other user items in order (#2301).
   * The shared config is never edited. Every textual candidate is parsed back before writing; an
   * uneditable/invalid TOML layout keeps the existing launch warning and cannot provide ownership.
   */
  private enableContextStatusLine(): void {
    this.configuredStatusLineItems = undefined;
    this.configuredStatusLinePattern = undefined;
    this.statusLineWarning = null;
    const configPath = join(this.isolatedCodexHome, "config.toml");
    // The private copy is rebuilt from the shared one at every launch, so the
    // operator must be pointed at the file their status_line actually lives in.
    const sharedConfigPath = join(this.sharedCodexHome, "config.toml");
    let content = "";
    try { content = readFileSync(configPath, "utf-8"); } catch { /* no file yet */ }

    const current = effectiveTuiStatusLine(content);
    if (current === "invalid") {
      this.statusLineWarning = t("codex.status_line_unverifiable", "tui.status_line is not a list of item names, or config.toml does not parse", sharedConfigPath);
      return;
    }
    const context = current?.find(item => CODEX_CONTEXT_STATUS_ITEM_RE.test(item)) ?? "context-remaining";
    const wanted = ["session-id", context, ...(current ?? []).filter(item => item !== context && item !== "session-id" && item !== "thread-id")];
    if (current && current.length === wanted.length && current.every((item, i) => item === wanted[i])) return;
    const array = `[${wanted.map(item => JSON.stringify(item)).join(", ")}]`;

    // TOML allows quoted keys: `"status_line" = [...]`, `"tui"."status_line"`,
    // `['tui']`. Every textual candidate is tried; parsing decides.
    const candidates: string[] = [];
    if (current) {
      // Canonicalize only the private array. UUID and Context survive before lower-value items.
      for (const m of content.matchAll(/["']?status_line["']?\s*=\s*\[([^\]]*)\]/g)) {
        candidates.push(`${content.slice(0, m.index)}status_line = ${array}${content.slice(m.index! + m[0].length)}`);
      }
    } else {
      // Rule 2a: no status_line at all → add a minimal one.
      const base = content.length && !content.endsWith("\n") ? `${content}\n` : content;
      // Also recognise quoted section headers: `["tui"]` and `['tui']`.
      if (/^\[["']?tui["']?\][^\n]*\n/m.test(base)) {
        candidates.push(base.replace(/^\[["']?tui["']?\][^\n]*\n/m, h => `${h}status_line = ${array}\n`));
      }
      candidates.push(`${base}\n[tui]\nstatus_line = ${array}\n`);
      // A config that defines tui with dotted keys cannot take a [tui] table.
      candidates.push(`tui.status_line = ${array}\n${base}`);
      // Nor can an inline `tui = { … }` table: the item goes inside it.
      candidates.push(base.replace(/^([ \t]*["']?tui["']?[ \t]*=[ \t]*\{)[ \t]*\}/m, `$1 status_line = ${array} }`));
      candidates.push(base.replace(/^([ \t]*["']?tui["']?[ \t]*=[ \t]*\{)/m, `$1 status_line = ${array},`));
    }
    const fixed = candidates.find(candidate => {
      const items = effectiveTuiStatusLine(candidate);
      return Array.isArray(items) && items.length === wanted.length && items.every((item, i) => item === wanted[i]);
    });
    if (!fixed) {
      this.statusLineWarning = t("codex.status_line_unverifiable", "no edit of tui.status_line could be verified", sharedConfigPath);
      return;
    }
    try {
      atomicWritePrivate(configPath, fixed);
    } catch (err) {
      // Never block launch on statusline config — but a verified edit that
      // could not be written leaves the pane as unready as an unfixable one.
      const reason = `the verified edit could not be written: ${(err as NodeJS.ErrnoException).code ?? "write failed"}`;
      this.statusLineWarning = t("codex.status_line_unverifiable", reason, sharedConfigPath);
    }
  }

  /** Null when the instance did not ask for a profile — today's behaviour. */
  private readProfile(config: CliBackendConfig): string | null {
    try {
      return resolveCredentialProfile(config.backendOptions);
    } catch {
      // A malformed name is refused where it is written; launching is not the
      // place to discover it, and falling back to the shared login is the
      // behaviour every instance had before profiles existed.
      return null;
    }
  }

  /**
   * Where this instance's `auth.json` comes from.
   *
   * The shared home unless a profile says otherwise. A profile owns the file
   * itself — not a copy, not a link — so codex refreshing the token writes
   * into that subscription and no other.
   */
  private authSourceDir(): string {
    if (!this.credentialProfile) return this.sharedCodexHome;
    const spec = credentialHomeSpec(this.binaryName);
    if (!spec) return this.sharedCodexHome;
    const home = credentialProfileHome(getAgendHome(), this.binaryName, this.credentialProfile);
    prepareCredentialProfileHome(spec, home);
    return home;
  }

  preTrust(workDir: string): void {
    this.authorizedTrust = null;
    const paths = codexTrustPaths(workDir);
    const configPath = join(this.isolatedCodexHome, "config.toml");
    let content = "";
    try { content = readFileSync(configPath, "utf-8"); } catch {}
    const updated = setProjectTrusted(content, paths.root);
    if (updated !== content) atomicWritePrivate(configPath, updated);
    // Do not authorize an automatic Enter merely because the write returned:
    // a stale/untrusted section in the effective isolated config must fail shut.
    const onDisk = readFileSync(configPath, "utf-8");
    if (effectiveProjectTrust(onDisk, paths.root) !== "trusted") throw new Error("Codex project trust did not persist");
    this.authorizedTrust = paths;
  }

  /**
   * Preserve Codex login/session/cache sharing while isolating config.toml
   * and the CODEX_HOME-scoped app-server daemon/control runtime directories.
   */
  /** Session dirs every instance must share with the terminal CLI (#506). */
  private static readonly SHARED_SESSION_DIRS = ["sessions", "archived_sessions"] as const;
  private static readonly PRIVATE_RUNTIME_DIRS = new Set(["app-server-daemon", "app-server-control"]);

  private prepareIsolatedHome(): void {
    mkdirSync(this.isolatedCodexHome, { recursive: true, mode: 0o700 });
    chmodSync(this.isolatedCodexHome, 0o700);
    if (this.sharedCodexHome === this.isolatedCodexHome) return;

    // #1034: Codex's private socket directory check rejects directory symlinks.
    // Detach only the exact shared-home links the old mirror pass created,
    // including dangling links. Leave private directories and other links
    // alone; Codex will create its own real runtime directories on launch.
    for (const name of CodexBackend.PRIVATE_RUNTIME_DIRS) {
      const target = join(this.isolatedCodexHome, name);
      try {
        if (lstatSync(target).isSymbolicLink()
          && readlinkSync(target) === join(this.sharedCodexHome, name)) {
          unlinkSync(target);
        }
      } catch { /* absent, or another startup already detached the link */ }
    }

    // The session dirs must exist in the SHARED home before the symlink pass:
    // on a fresh install they don't yet, so no link was created, and the first
    // archive made Codex create a REAL dir in the instance-private home — a
    // permanent fork the terminal CLI could never see (#506). mkdir -p is
    // EEXIST-safe under concurrent instance startup.
    for (const dir of CodexBackend.SHARED_SESSION_DIRS) {
      try { mkdirSync(join(this.sharedCodexHome, dir), { recursive: true, mode: 0o700 }); } catch { /* best effort */ }
    }

    // Heal homes that already forked: merge the private real dir back into the
    // shared one (never overwriting), then replace it with the symlink.
    for (const dir of CodexBackend.SHARED_SESSION_DIRS) {
      this.migrateDivergedSessionDir(dir);
    }

    // Older versions linked SQLite's WAL/SHM files independently of their
    // base database. If the base file had already been created privately,
    // that split one SQLite database across two homes and caused CANTOPEN (or
    // worse, cross-database journal recovery). Remove only links AgEnD made to
    // the matching shared-home path; real private sidecars remain untouched.
    const healedSidecars: string[] = [];
    for (const name of readdirSync(this.isolatedCodexHome)) {
      if (!SQLITE_SIDECAR_RE.test(name)) continue;
      const target = join(this.isolatedCodexHome, name);
      try {
        if (!lstatSync(target).isSymbolicLink()) continue;
        const linkTarget = resolve(dirname(target), readlinkSync(target));
        if (linkTarget !== join(this.sharedCodexHome, name)) continue;
        unlinkSync(target);
        healedSidecars.push(name);
      } catch {
        // A concurrent process may remove an ephemeral sidecar/link first.
      }
    }
    if (healedSidecars.length > 0) {
      console.warn(`[agend] removed unsafe Codex SQLite sidecar links: ${healedSidecars.join(", ")}`);
    }

    // One file, possibly from somewhere else. Everything below is unchanged:
    // sessions, the thread/state/memory databases and every cache still come
    // from the shared home, which is why switching subscription does not throw
    // the conversation away.
    this.linkAuthFile();

    for (const name of readdirSync(this.sharedCodexHome)) {
      if (CodexBackend.PRIVATE_RUNTIME_DIRS.has(name)) continue;
      if (name === "config.toml" || name === AGEND_MCP_CLEANUP_LOCK || name.startsWith(".config.toml.")) continue;
      if (name === CODEX_AUTH_FILE) continue; // handled above, possibly from a profile
      // SQLite resolves a symlinked base DB to the shared path and creates its
      // own adjacent sidecars there. Linking sidecars separately is redundant
      // for shared bases and corrupts the file set for private bases.
      if (SQLITE_SIDECAR_RE.test(name)) continue;
      const source = join(this.sharedCodexHome, name);
      const target = join(this.isolatedCodexHome, name);
      if (existsSync(target)) continue;
      try {
        const type = lstatSync(source).isDirectory() ? "dir" : "file";
        symlinkSync(source, target, type);
      } catch {
        // State/cache links are compatibility aids; config isolation must not
        // fail merely because a concurrently-created cache entry disappeared.
      }
    }
  }

  /**
   * Point this home's `auth.json` at whichever login it should use.
   *
   * Codex refreshes the token by writing through the link rather than replacing
   * it — observed across every instance home on a machine that has been running
   * this arrangement for months, with the shared file's mtime moving. That is
   * behaviour, though, not a contract: a release that starts renaming over the
   * file would leave a real file here and quietly fork the login, with refreshes
   * landing somewhere the profile never sees. So a real file where a link
   * belongs is treated as exactly that — reported, and put back.
   */
  private linkAuthFile(): void {
    const source = join(this.authSourceDir(), CODEX_AUTH_FILE);
    const target = join(this.isolatedCodexHome, CODEX_AUTH_FILE);

    let existing: ReturnType<typeof lstatSync> | null = null;
    try { existing = lstatSync(target); } catch { /* absent */ }

    if (existing?.isSymbolicLink()) {
      let current = "";
      try { current = resolve(dirname(target), readlinkSync(target)); } catch { /* unreadable */ }
      if (current === source) return;
      try { unlinkSync(target); } catch { /* raced */ }
    } else if (existing) {
      // Not a link: codex replaced it, or an older AgEnD copied it. Either way
      // the refreshes it has been collecting are stranded in this instance's
      // home, so say so rather than deleting them silently.
      const stranded = `${target}.replaced-${Date.now()}`;
      try {
        renameSync(target, stranded);
        console.warn(
          `[agend] codex replaced ${CODEX_AUTH_FILE} in ${this.isolatedCodexHome} with a real file — `
          + `its login was no longer shared. Kept a copy at ${stranded} and re-linked to ${source}.`,
        );
      } catch {
        return; // cannot move it; leave the instance working on what it has
      }
    }

    if (!existsSync(source)) return; // not logged in yet; codex will create it
    try {
      symlinkSync(source, target, "file");
    } catch {
      // EEXIST from a concurrent start is the ordinary case and means the link
      // is already there.
    }
  }

  /**
   * One-time heal for an instance whose isolated home grew a REAL session dir
   * (#506): merge it into the shared home without overwriting anything, and
   * only after both the copy and the removal succeed put the symlink in its
   * place. Any failure keeps the private dir — sessions are never the thing
   * sacrificed for tidiness — and logs what happened.
   */
  private migrateDivergedSessionDir(name: string): void {
    const target = join(this.isolatedCodexHome, name);
    let st: ReturnType<typeof lstatSync>;
    try {
      st = lstatSync(target);
    } catch {
      return; // absent — the symlink pass below will create the link
    }
    if (st.isSymbolicLink()) return; // already correct
    if (!st.isDirectory()) {
      console.warn(`[agend] codex-home/${name} is neither a symlink nor a directory — leaving it untouched`);
      return;
    }

    const shared = join(this.sharedCodexHome, name);
    try {
      mkdirSync(shared, { recursive: true, mode: 0o700 });
      // cp -rn semantics: collisions keep the shared copy. Session rollout
      // filenames are timestamp+uuid, so a genuine collision means the same
      // file — skipping is lossless either way.
      cpSync(target, shared, { recursive: true, force: false, errorOnExist: false });
      rmSync(target, { recursive: true });
      symlinkSync(shared, target, "dir");
      console.warn(`[agend] migrated diverged codex ${name} into shared home: ${shared}`);
    } catch (err) {
      // Keep whatever is left of the private dir. The copy never overwrites, so
      // a retry on next start is safe; worst case is duplicated files in the
      // shared home, never lost ones.
      console.warn(`[agend] codex ${name} migration failed — keeping the instance-private dir (${(err as Error).message})`);
    }
  }

  /**
   * One-time migration for installations polluted by the old global `codex
   * mcp add` path. The lock protects separate fleet processes/upgrades, and
   * atomic rename prevents readers from observing a truncated config.
   */
  private cleanSharedConfig(): void {
    if (this.sharedCodexHome === this.isolatedCodexHome) return;
    mkdirSync(this.sharedCodexHome, { recursive: true, mode: 0o700 });
    const lockPath = join(this.sharedCodexHome, AGEND_MCP_CLEANUP_LOCK);
    let lockFd: number | undefined;
    const acquire = (): boolean => {
      try {
        lockFd = openSync(lockPath, "wx", 0o600);
        return true;
      } catch {
        return false;
      }
    };

    if (!acquire()) {
      try {
        if (Date.now() - statSync(lockPath).mtimeMs > AGEND_MCP_CLEANUP_LOCK_STALE_MS) {
          unlinkSync(lockPath);
          if (!acquire()) return;
        } else {
          return;
        }
      } catch {
        return;
      }
    }

    try {
      const configPath = join(this.sharedCodexHome, "config.toml");
      let content: string;
      try { content = readFileSync(configPath, "utf-8"); } catch { return; }
      const cleaned = stripAgendMcpTables(content);
      if (cleaned !== content) atomicWritePrivate(configPath, cleaned);
    } finally {
      if (lockFd !== undefined) {
        try { closeSync(lockFd); } catch {}
      }
      try { unlinkSync(lockPath); } catch {}
    }
  }

  protected readConfiguredStatusLineItems(): string[] | null {
    if (this.configuredStatusLineItems !== undefined) return this.configuredStatusLineItems;
    try {
      const config = tomlTable(parseToml(readFileSync(join(this.isolatedCodexHome, "config.toml"), "utf-8")));
      const tui = tomlTable(config?.tui);
      const items = tui?.status_line;
      this.configuredStatusLineItems = Array.isArray(items) && items.every(item => typeof item === "string")
        ? items as string[]
        : null;
    } catch {
      this.configuredStatusLineItems = null;
    }
    return this.configuredStatusLineItems;
  }

  /**
   * #2893: why the authorized folder-trust answer did not take this prompt (log only): what the pane shows against what
   * preTrust authorized for this launch, and whether the instance's config trusts the folder codex is asking about. A
   * field case of a held trust prompt then explains itself in daemon.log.
   */
  protected trustHoldReason(pane: string): Record<string, unknown> {
    const state = codexTrustPromptState(pane), authorized = this.authorizedTrust;
    const configPath = join(this.isolatedCodexHome, "config.toml");
    let configTrust: unknown = "unreadable";
    if (state.folder) {
      try { configTrust = effectiveProjectTrust(readFileSync(configPath, "utf-8"), state.root ?? state.folder) ?? "absent"; } catch { /* unreadable */ }
    }
    // The same test as the startup entry's authorized answer: when it holds, nothing differs — say so, never a mismatch.
    const rootMatches = authorized !== null && (state.rootNote === "absent" ? authorized.root === authorized.cwd
      : state.rootNote === "parsed" && state.root === authorized.root);
    const authorizedMatch = state.active && state.safeChoice && authorized !== null && state.folder === authorized.cwd && rootMatches;
    // hmsg-53600a2c, hmsg-07aa3ede: Trust is pressed whenever the cursor is on it; a hold is a layout, a row, or a press that did not
    // take. A Windows computer's pane gives its own reason (CodexPaneDetectors.trustHoldReason).
    const reason = !state.active ? "a trust layout AgEnD never answers (Folder access options, or Do you trust the files…)"
      : !state.trustCursor ? "the cursor is not on Trust and continue, or the options are not the known ones"
      : "Trust was already pressed for this prompt and it is still up";
    return { trustHoldReason: reason, authorizedMatch, promptFolder: state.folder, promptRoot: state.root, rootNote: state.rootNote,
      authorizedCwd: authorized?.cwd ?? null, authorizedRoot: authorized?.root ?? null, configPath, configTrust };
  }

  /** What an auto-trust answered (log only): the folder and root on the prompt, what preTrust covered, and the config path. */
  protected trustPaneFields(pane: string): Record<string, unknown> {
    const state = codexTrustPromptState(pane), authorized = this.authorizedTrust;
    return { promptFolder: state.folder, promptRoot: state.root, rootNote: state.rootNote,
      authorizedCwd: authorized?.cwd ?? null, authorizedRoot: authorized?.root ?? null,
      configPath: join(this.isolatedCodexHome, "config.toml") };
  }

  getContextUsage(): number | null {
    return null;
  }

  /** The thread is chosen by exact folder (planResume), not by instance. */
  launchedConversation(): "folder" | "fresh" { return this.lastLaunchResumes ? "folder" : "fresh"; }

  getSessionId(): string | null {
    // The resumed thread is chosen per launch from Codex's own state DB
    // (planResume); AgEnD persists no session id of its own (#913 was reverted).
    return null;
  }

  /** The launch as the database plans it — and, when it has no conversation for this directory, an auto-resume (M-2266). */
  private plannedCommand(config: CliBackendConfig, approvalFlag: string, sessionsDir: string,
    resumeBy: (id: string, why: string, bytes: number | null, path: string) => string): string {
    const plan = this.planResume(config);
    this.lastLaunchResumes = plan.mode === "resume" || plan.mode === "last";
    if (plan.mode === "resume") {
      const path = selectedCodexRolloutPath(this.stateDbPath(), config.workingDirectory, plan.id);
      this.resumedRollout = { path, id: plan.id };
      this.quotaReplay = path ? snapshotCodexQuotaHistory(path) : null;
      return `${this.binaryPath} resume ${shellQuote(plan.id)} ${approvalFlag}`;
    }
    if (plan.mode === "last") {
      this.launchWarning = t("codex.resume_db_unreadable_last", plan.cause);
      return `${this.binaryPath} resume --last ${approvalFlag}`;
    }
    if (plan.reason === "unreadable-with-siblings") {
      this.launchWarning = t("codex.resume_db_unreadable_fresh", plan.cause);
      return `${this.binaryPath} ${approvalFlag}`;
    }
    // #1053 found these and only told the person; M-2266 (the user's choice) resumes it: codex's database has no
    // conversation for this directory, but its newest CLI rollout of exactly this directory, with a turn, is still
    // there — `codex resume <id>` reads it.
    const found = newestResumableRollout(sessionsDir, config.workingDirectory, undefined, this.failedResumes());
    if (found) return resumeBy(found.id, t("codex.resume_auto", config.workingDirectory, found.id), found.bytes, found.path);
    return `${this.binaryPath} ${approvalFlag}`;
  }

  /** The database this instance's codex writes (see planResume). */
  private stateDbPath(): string {
    const instanceDb = join(this.isolatedCodexHome, "state_5.sqlite");
    const sharedDb = join(this.sharedCodexHome, "state_5.sqlite");
    return existsSync(instanceDb) || sharedDb === instanceDb ? instanceDb : sharedDb;
  }

  /** M-2266: read and remove a JSON `{ id }` file in the instance directory; the id, or null. */
  private takeIdFile(name: string): string | null { return this.takeResumeFile(name)?.id ?? null; }
  /** `only` (S-1613): this conversation or a new one, never another of the folder. */
  private takeResumeFile(name: string): { id: string; only: boolean } | null {
    const path = join(this.instanceDir, name);
    let found: { id: string; only: boolean } | null = null;
    try {
      const v = JSON.parse(readFileSync(path, "utf-8")) as { id?: unknown; only?: unknown };
      if (typeof v.id === "string" && /^[0-9a-f-]{36}$/i.test(v.id)) found = { id: v.id, only: v.only === true };
    } catch { /* absent or unreadable */ }
    try { unlinkSync(path); } catch { /* absent */ }
    return found;
  }
  private takeResumeAttempt(): string | null { return this.takeIdFile(CODEX_RESUME_ATTEMPT_FILE); }
  private takeResumeNext(): { id: string; only: boolean } | null { return this.takeResumeFile(CODEX_RESUME_NEXT_FILE); }
  /** M-2266: conversations an auto-resume tried and codex could not open; never auto-picked again. */
  private failedResumes(): Set<string> {
    try {
      const v = JSON.parse(readFileSync(join(this.instanceDir, CODEX_RESUME_FAILED_FILE), "utf-8")) as { ids?: unknown };
      return new Set(Array.isArray(v.ids) ? v.ids.filter((x): x is string => typeof x === "string") : []);
    } catch { return new Set(); }
  }
  private rememberFailedResume(id: string): void {
    const ids = [...this.failedResumes(), id].slice(-50);
    try { writeFileSync(join(this.instanceDir, CODEX_RESUME_FAILED_FILE), JSON.stringify({ ids: [...new Set(ids)] }), { mode: 0o600 }); }
    catch { /* best effort: then the next launch may try it once more, and fall back again */ }
  }
  private writeResumeAttempt(id: string): void {
    try { writeFileSync(join(this.instanceDir, CODEX_RESUME_ATTEMPT_FILE), JSON.stringify({ id, at: new Date().toISOString() }), { mode: 0o600 }); }
    catch { /* without it a failed resume is only retried, as any failed launch is */ }
  }

  /** Which Codex session this launch resumes (#984). Reads, never writes, Codex state. */
  private planResume(config: CliBackendConfig): CodexResumePlan {
    // Read the database Codex actually writes: the one in this instance's
    // CODEX_HOME. Normally that is a link to the shared file (same result).
    // But when the shared home had no state DB yet at the first launch, Codex
    // created a private one in the instance home, and the shared path reads
    // as missing for ever: every restart fell back to `--last` or a fresh
    // start (#1028). The shared file is only a fallback for an instance home
    // that has NO database. One that exists but cannot be read (corrupt, an
    // unknown schema) stays unreadable, with its warning: the shared file is
    // not what this CODEX_HOME resumes from, so answering from it could
    // silently start fresh or resume a session this home cannot see.
    const instanceDb = join(this.isolatedCodexHome, "state_5.sqlite");
    const sharedDb = join(this.sharedCodexHome, "state_5.sqlite");
    const stateDb = existsSync(instanceDb) || sharedDb === instanceDb ? instanceDb : sharedDb;
    // No database at all is a Codex home that never ran (a fresh install):
    // there is nothing to resume, so it is a new conversation, not an
    // unreadable database (SQLITE_CANTOPEN) falling back to `--last` (#2743).
    // Only on proof: neither database path exists (ENOENT, not an unreadable
    // home), and a complete walk of both sessions dirs finds no rollout of
    // this directory. With one, or with anything unreadable, the database is
    // missing for a reason AgEnD cannot see (a renamed file in a new Codex),
    // and that keeps today's warned unreadable path.
    const neverRan = codexStateDbAbsent(instanceDb) && codexStateDbAbsent(sharedDb)
      && [this.isolatedCodexHome, this.sharedCodexHome].every(home => cwdRolloutsProvenAbsent(join(home, "sessions"), config.workingDirectory));
    const lookup: ExactCwdSession = neverRan
      ? { kind: "none" }
      : findExactCwdCodexSession(stateDb, config.workingDirectory);
    return planCodexResume(lookup, () => {
      // Without the fleet's peer list the repository cannot be proven
      // sibling-free, so `--last` stays off the table.
      const peers = config.peerWorkingDirectories?.();
      return peers ? codexSiblingState(config.workingDirectory, peers) : "siblings";
    });
  }

  consumeLaunchWarning(): string | null {
    const warnings = [this.packageWarning, this.statusLineWarning, this.launchWarning].filter((w): w is string => !!w);
    this.packageWarning = null;
    this.statusLineWarning = null;
    this.launchWarning = null;
    return warnings.length ? warnings.join("\n") : null;
  }

  // Codex has no `/effort`; reasoning effort is the `model_reasoning_effort`
  // config key (settable per launch with `-c`). The TUI reads it at startup, so
  // a change needs a respawn — restart, not runtime.
  getEffortStrategy(): "runtime" | "restart" | "unsupported" { return EFFORT_CAPABILITIES.codex.strategy; }

  /**
   * Effort levels are PER MODEL in Codex, published in the same models_cache
   * that listModels reads (`supported_reasoning_levels`). Verified against a
   * live cache on 2026-08-03:
   *
   *   gpt-5.6-sol / -terra   low, medium, high, xhigh, max, ultra
   *   gpt-5.6-luna           low, medium, high, xhigh, max
   *   gpt-5.5 / 5.4 / -mini  low, medium, high, xhigh
   *
   * The old static ["low","medium","high"] under-reported every one of them —
   * /effort refused `xhigh` for models whose own default IS xhigh (gpt-5.5).
   * `model_reasoning_effort` is not validated by the CLI either (a bogus value
   * launches fine, verified live), so this list is the only guard rail.
   *
   * Levels outside the fleet's canonical ladder (`ultra`) are filtered out:
   * clampEffort and validateEffort know low…max, and offering a level the rest
   * of the pipeline rejects would break /effort in a worse way than omitting
   * it. Fallback when the cache or the model entry is missing: low…xhigh, the
   * floor every catalog model supports today.
   */
  getEffortLevels(): string[] {
    return readCodexEffortLevels({
      isolatedHome: this.isolatedCodexHome,
      sharedHome: this.sharedCodexHome,
      model: this.lastKnownModel,
    });
  }

  /** Model passed to the most recent buildCommand, when this backend launched the CLI. */
  private lastKnownModel: string | null = null;

  /**
   * Codex has no `codex models` command. Its TUI/app-server maintains an
   * account-aware model catalog in $CODEX_HOME/models_cache.json, so consume
   * that cache best-effort and hide internal-only entries. A small documented
   * fallback keeps `/model` usable before the first TUI catalog refresh.
   */
  /** Explicit discovery must read/refetch the same proven home. Never borrow a global custom-provider catalog. */
  private discoveryHome(config?: CliBackendConfig): string {
    if (!config) return existsSync(join(this.isolatedCodexHome, "models_cache.json")) ? this.isolatedCodexHome : this.sharedCodexHome;
    const provider = config.backendOptions?.provider;
    if (provider) {
      if (config.credentialStoreHome) throw new Error("Provider and named account catalog cannot be proven together");
      const parsed = parseToml(readFileSync(join(this.isolatedCodexHome, "config.toml"), "utf8"));
      if (parsed.model_provider !== provider || parsed.profile) throw new Error("Provider catalog not prepared for this Agent");
      return this.isolatedCodexHome;
    }
    // A previous private provider must not win over this requested default account.
    const home = config.credentialStoreHome ?? this.sharedCodexHome;
    const path = join(home, "config.toml");
    if (existsSync(path)) {
      const parsed = parseToml(readFileSync(path, "utf8"));
      if (parsed.profile || (parsed.model_provider && parsed.model_provider !== "openai")) throw new Error("Default account catalog cannot be proven");
    }
    return home;
  }

  async listModels(config?: CliBackendConfig): Promise<ModelOption[]> {
    try {
      const cachePath = join(this.discoveryHome(config), "models_cache.json");
      if (statSync(cachePath).size > CODEX_MODELS_CACHE_MAX_BYTES) {
        return config ? [] : CODEX_FALLBACK_MODELS.map(model => ({ ...model }));
      }

      const parsed = JSON.parse(readFileSync(cachePath, "utf-8")) as { models?: unknown };
      if (!Array.isArray(parsed.models)) throw new Error("missing models array");

      const seen = new Set<string>();
      const models: ModelOption[] = [];
      for (const raw of parsed.models) {
        if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
        const item = raw as Record<string, unknown>;
        if (item.visibility === "hide" || item.hidden === true) continue;
        const id = typeof item.slug === "string" ? item.slug.trim() : "";
        if (!id || !SAFE_MODEL_ID_RE.test(id) || seen.has(id)) continue;
        seen.add(id);
        const label = typeof item.display_name === "string" && item.display_name.trim()
          ? item.display_name.trim()
          : id;
        const description = typeof item.description === "string" && item.description.trim()
          ? item.description.trim()
          : undefined;
        models.push(description ? { id, label, description } : { id, label });
      }
      if (models.length > 0) return models;
    } catch { /* missing/stale/unknown cache format — use documented fallback */ }

    return config ? [] : CODEX_FALLBACK_MODELS.map(model => ({ ...model }));
  }

  /**
   * Make codex refetch its account catalog into models_cache.json.
   *
   * listModels() only reads that file; codex writes it. Measured on 0.156.0:
   * `codex debug models` fetches the catalog when the cache is older than
   * codex's own TTL (about five minutes — a 4-minute-old cache was served as
   * is, a 6-minute-old one was refetched) and rewrites the file with a new
   * `fetched_at`. `--bundled` would skip the fetch, so it is not passed.
   *
   * What this does NOT force: a cache codex fetched in the last ~5 minutes is
   * trusted by codex and returned unchanged. There is no flag to bypass that,
   * and a list at most five minutes old is not the staleness this exists for.
   *
   * Targets the same CODEX_HOME listModels() reads, so the refetch lands in the
   * file that is read next.
   */
  async refreshModelCatalog(config?: CliBackendConfig): Promise<void> {
    const home = this.discoveryHome(config);
    // Worker termination can outlive the caller and leave the CLI running.
    // Publish its own keeper receipt before spawn so even a new Fleet sees it.
    const gated = !!config?.codexCatalogDataDir && process.platform !== "win32";
    const data = config?.codexCatalogDataDir;
    let receipt = data && !gated ? reserveCodexProcess(data, codexLocation(home), true) : undefined;
    let child: import("node:child_process").ChildProcess | undefined;
    try {
      // A terminated isolate closes stdin. Only exec after the receipt
      // identifies this exact PID. No paths or arguments enter shell source.
      const args = gated
        ? ["-c", 'IFS= read -r start && [ "$start" = go ] && exec "$@"', "agend", this.binaryPath, "debug", "models"]
        : ["debug", "models"];
      const run = execFileAsync(gated ? "/bin/sh" : this.binaryPath, args, {
        env: { ...process.env, CODEX_HOME: home },
        timeout: CODEX_CATALOG_REFRESH_TIMEOUT_MS,
        maxBuffer: CODEX_MODELS_CACHE_MAX_BYTES * 2,
      });
      child = run.child;
      try {
        if (gated && data) {
          if (!child.pid) throw Error("Codex launcher did not start");
          // Publish once with the final PID. No worker-owned pid-less file,
          // even if the worker dies during spawn or the admission check.
          receipt = reserveCodexProcess(data, codexLocation(home), true, child.pid);
        } else receipt?.started(child.pid);
        if (receipt) {
          child.once("exit", receipt.exited);
          child.once("close", receipt.exited);
        }
        if (gated) child.stdin?.end("go\n");
      } catch (error) {
        if (gated) child.stdin?.destroy();
        await run.catch(() => {});
        throw error;
      }
      await run;
    } finally {
      // A failed kill is not proof that the child exited. Leave its receipt
      // for the normal holder sweep in that case or if this isolate dies.
      if (!child?.pid || child.exitCode != null || child.signalCode != null) receipt?.exited();
    }
  }

  async probeCLIEnv(config?: CliBackendConfig): Promise<{ version?: string; models: ModelOption[]; currentModel?: string }> {
    // The configured model is readable from the isolated base config. Fall
    // back to the shared user config before this instance has been prepared.
    let currentModel: string | undefined;
    try {
      const isolatedConfig = join(this.isolatedCodexHome, "config.toml");
      const configPath = existsSync(isolatedConfig)
        ? isolatedConfig
        : join(this.sharedCodexHome, "config.toml");
      currentModel = readFileSync(configPath, "utf-8")
        .split("\n")
        .map(l => l.trim())
        .filter(l => !l.startsWith("#"))            // skip comments
        .map(l => l.match(/^model\s*=\s*["']([^"']+)["']/)?.[1])  // `model` only, not *_model
        .find((v): v is string => !!v);
    } catch { /* no config / unreadable */ }
    return { version: probeCliVersion(this.binaryPath), models: await this.listModels(config?.catalogDiscovery ? config : undefined), currentModel };
  }

  cleanup(config: CliBackendConfig): void {
    // Never mutate the shared Codex config from instance cleanup. Remove the
    // private AgEnD capability while preserving sessions and user settings.
    try {
      const configPath = join(this.isolatedCodexHome, "config.toml");
      const content = readFileSync(configPath, "utf-8");
      atomicWritePrivate(configPath, stripAgendMcpTables(content));
    } catch { /* best effort */ }
    this.cleanSharedConfig();

    // Remove fleet instructions marker block from AGENTS.md
    try {
      const agentsMd = join(config.workingDirectory, "AGENTS.md");
      const isEmpty = removeMarker(agentsMd, config.instanceName);
      if (isEmpty && existsSync(agentsMd)) unlinkSync(agentsMd);
    } catch { /* best effort */ }

    // Remove trust entry from the isolated Codex config.
    try {
      const configPath = join(this.isolatedCodexHome, "config.toml");
      const content = readFileSync(configPath, "utf-8");
      const escaped = config.workingDirectory.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const re = new RegExp(`\\n?\\[projects\\."${escaped}"\\]\\ntrust_level = "trusted"\\n?`);
      if (re.test(content)) {
        atomicWritePrivate(configPath, content.replace(re, "\n"));
      }
    } catch { /* best effort */ }
  }
}
