import { busyQueueReleases } from "../cli-registry.js";
import { LaunchVersion } from "./launch-version.js";
import { agyOnboardingDialogs } from "./agy-onboarding.js";
import { ensureAgendHome } from "../agend-home.js";
import { seedFirstRun } from "../antigravity-first-run.js";
import {
  AGY_LAUNCH_ID_ENV,
  agyConversationDbExists,
  clearAgyStatusLineData,
  ensureAntigravityAgentHome,
  linkAntigravityAuthFile,
  replacedLoginText,
  migrateLegacyAntigravityConversation,
  agyMigrationMismatch,
  markAgyMigrationMismatchNoticeShown,
  readRecordedAgyConversationId,
  shouldUsePerAgentAntigravityHome,
  writeAgyStatusLineScript,
} from "./antigravity-home.js";
import { credentialHomeSpec, credentialProfileHome, credentialProfileLaunch, credentialProfileLaunchAt, prepareCredentialProfileHome, resolveCredentialProfile } from "./credential-profile.js";
import { antigravityStoreHasLogin } from "../antigravity-store.js";
import { CANONICAL_EFFORT, EFFORT_CAPABILITIES, agyEffortLevels, readAgyCliEnv } from "./effort-metadata.js";
import { flagEffort, readHelpText, resolveAgyLaunch } from "./launch-effort.js";
import { createHash, randomUUID } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import { ensureInstanceDir } from "../private-dir.js";
import { LAUNCH_TOKEN_ENV, LAUNCH_TOKEN_FILE_ENV, writeLaunchTokenFile } from "../channel/launch-token.js";
import { homedir } from "node:os";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  closeSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import {
  type CliBackend,
  type CliBackendConfig,
  type ErrorPattern,
  type InputBox,
  type InputDraft,
  type RemoteCardOption,
  type RemoteQuestionCard,
  type RuntimeDialog,
  type StartupDialog,
  cliBinaryIdentity,
  resolveBinary,
  shellQuote,
  warnIfModelMismatch,
} from "./types.js";
import { appendWithMarker, listMarkerIds, removeMarker } from "./marker-utils.js";
import { AGY_RULE_FILE_MAX_BYTES } from "../instruction-file-sizes.js";
import { getAgendHome } from "../paths.js";
import { PIE_CLASS } from "../tui-glyphs.js";
import { t } from "../locale.js";
import { quotaLine, quotaPausedLine, type QuotaReset } from "../quota-notice.js";
import { SELECTION_REQUEST_MAX } from "../selection-card.js";

const AGY_ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g;
const AGY_CTRL_CHARS = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\x1b]/;
const AGY_CARD_BORDER = /^[ \t]*[─━═▔▁]{8,}[ \t]*$/;
const AGY_CARD_BOX_EDGE = /^[ \t]*[╭╰┌└][─━═]{6,}[╮╯┐┘]?[ \t]*$/;
const AGY_COLLAPSED_LINES = /^[ \t]*(?:…|\.\.\.)[ \t]*\+?\d+[ \t]+lines?\b/i;

function agyInOpenFence(rows: readonly string[], beforeIndex: number): boolean {
  let fence: string | null = null;
  for (let i = 0; i < beforeIndex; i++) {
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(rows[i]!)?.[1];
    if (!marker) continue;
    if (fence === null) fence = marker;
    else if (marker[0] === fence[0] && marker.length >= fence.length) fence = null;
  }
  return fence !== null;
}

/**
 * Board 0340ec89: the instructions file agy reads, relative to the workspace. agy (verified 1.3.6) loads
 * `.agents/AGENTS.md`, the root `AGENTS.md` and `GEMINI.md` — not the lowercase `.agents/agents.md` AgEnD wrote before,
 * which on a case-sensitive filesystem (Linux) it never read (tests/fixtures/agy-1.3.6-audit). The root `AGENTS.md` is
 * shared with codex, grok and muse instances in the same workspace, so agy keeps its own folder.
 */
export const AGY_AGENTS_FILE = join(".agents", "AGENTS.md");
const AGY_LEGACY_AGENTS_FILE = join(".agents", "agents.md");

/**
 * M-4841: core fleet messaging tools marked eager in agy's `mcp_config.json`
 * (`mcpServers["agend-fleet"].tools.<name>.eager: true`, verified against agy 1.6.1's
 * `McpServerToolsValue` schema and `mcp.isActiveEagerTool`). All other tools stay lazy
 * so agy avoids loading ~54+ non-core schemas on every turn.
 */
export const AGY_EAGER_TOOLS = [
  "reply",
  "react",
  "send_to_instance",
  "report_result",
  "delivery_status",
] as const;

export function agyEagerToolsConfig(): Record<string, { eager: true }> {
  return Object.fromEntries(AGY_EAGER_TOOLS.map(name => [name, { eager: true as const }]));
}

/** Whether two paths are one file (same device and inode): on a case-insensitive filesystem the two names are. */
function sameFile(a: string, b: string): boolean {
  try { const x = statSync(a), y = statSync(b); return x.ino === y.ino && x.dev === y.dev; } catch { return false; }
}
/** The legacy lowercase file, when it is a file of its own (not the new name on a case-insensitive filesystem). */
export function agyLegacyAgentsFile(workDir: string): string | null {
  const lower = join(workDir, AGY_LEGACY_AGENTS_FILE);
  return existsSync(lower) && !sameFile(lower, join(workDir, AGY_AGENTS_FILE)) ? lower : null;
}
/**
 * Before anything writes agy's instructions: a legacy `.agents/agents.md` with no `.agents/AGENTS.md` beside it becomes
 * that file (moved whole, so a person's own lines in it are kept — and now read). When anything already sits at the new
 * name the legacy file is left as it is; each writer then moves only its own AgEnD block out of it. On a case-insensitive
 * filesystem the two names are one file: nothing to do.
 *
 * The move never replaces what is at the new name (#1914 review): link(2) refuses any existing entry there — a file, a
 * directory, a symlink even a dangling one — and one that appears meanwhile; only after it succeeds does the legacy name
 * go. Where hard links are not possible the legacy file stays (writers move their blocks out, as when both exist).
 */
export function migrateAgyAgentsFile(workDir: string): void {
  const lower = agyLegacyAgentsFile(workDir);
  if (!lower) return;
  try { linkSync(lower, join(workDir, AGY_AGENTS_FILE)); } catch { return; }
  try { unlinkSync(lower); } catch { /* another instance removed it first */ }
}
/** A symlink whose target does not exist: writing through it would create a file wherever it points. */
export function danglingSymlink(path: string): boolean {
  try { return lstatSync(path).isSymbolicLink() && !existsSync(path); } catch { return false; }
}

/** Parse `agy models`, which may emit TSV slug/display pairs or legacy single-column names. */
/**
 * agy's logged-out startup screen, as the CLI paints it (captured offline from 1.0.10 and 1.3.1):
 *
 *   Welcome to the Antigravity CLI. You are currently not signed in.
 *   Select login method:
 *   > 1. Google OAuth
 *     2. Use a Google Cloud project
 *   ↑/↓ Navigate · enter Select            (1.0.10: [Use arrow keys to navigate, Enter to select])
 *
 * Bottom-anchored: the not-signed-in line, then the title, then only numbered option rows and at most one key-hint
 * row. A transcript that quotes the screen has the prompt below it, so it never matches. ("not logged into
 * Antigravity", the old pattern, is only ever written to agy's log file, never to the pane.)
 */
export function agyLoginScreenActive(pane: string): boolean {
  const rows = pane.replace(/\r/g, "").split("\n").map(row => row.replace(/\s+$/, "")).filter(row => row.trim() !== "");
  let title = -1;
  for (let i = rows.length - 1; i >= 0; i--) if (/^[ \t]*Select login method:$/.test(rows[i]!)) { title = i; break; }
  if (title < 1 || !/You are currently not signed in\.?$/.test(rows[title - 1]!)) return false;
  const below = rows.slice(title + 1);
  let options = 0;
  while (options < below.length && /^[ \t]*(?:[>❯›][ \t]*)?\d\.[ \t]+\S/.test(below[options]!)) options++;
  const rest = below.slice(options);
  return options >= 2 && (rest.length === 0 || (rest.length === 1 && /navigate/i.test(rest[0]!) && /select/i.test(rest[0]!)));
}

/** The reconstructed (#415-era incident) busy row: star/dot glyph, verb, ellipsis, and a timer or "(esc to cancel)". */
const AGY_LEGACY_BUSY_ROW = /^[ \t]*[·✢✶✻✽][ \t]+\p{L}[^\n]*(?:…|\.\.\.)[^\n]*(?:\b\d+(?:\.\d+)?s\b|\(esc to cancel\))/mu;
/**
 * #1328, agy 1.3.1's live working row (see getBusyPattern): a braille frame at column 0 + verb + ellipsis, directly
 * above the live composer box (separator, 1–8 input rows, separator), then at most 3 footer rows and the pane's end.
 * M-4782: agy (1.5.32 and 1.6.0 alike, captured in the 1.6.0 audit rig) may paint, between that row and the box, one
 * rotating tip (`└ Tip: …`) and the rows of messages queued behind the turn (`▸ <message> (alt+m to send immediately)`).
 * Without them, a working agy with a tip on screen read as idle and ready.
 * M-4813: the row's elapsed time is agy's own format (%ds, %.1fs, then "%dm %ds" and "%dh %dm" past a minute and an
 * hour), alone or inside the cancel hint as "(%s · esc to cancel)" (the /compact row). Only "Ns" and a bare
 * "(esc to cancel)" were read, so a step running past a minute, and every /compact, read as not working.
 */
const AGY_ELAPSED = "\\d+(?:\\.\\d+)?s|\\d+m(?: \\d+s)?|\\d+h(?: \\d+m)?";
const AGY_WORKING_ROW_ABOVE_COMPOSER = new RegExp(
  "^[\\u2800-\\u28FF][ \\t]+\\p{L}[^\\n]*?(?:…|\\.\\.\\.)[ \\t]*"
  + `(?:\\((?:(?:${AGY_ELAPSED}) · )?esc to cancel\\)|${AGY_ELAPSED})?[ \\t]*\\r?\\n`
  + "(?:└ Tip: [^\\n]*\\r?\\n)?(?:▸ [^\\n]*\\r?\\n){0,8}"
  + "(?:[ \\t]*\\r?\\n)*─{20,}[ \\t]*\\r?\\n(?:[^\\n]*\\r?\\n){1,8}?─{20,}[ \\t]*(?:\\r?\\n[^\\n]*){0,3}?\\s*(?![\\s\\S])",
  "mu",
);

// M-3933: agy 1.5.20 added an error-retry prompt; this is its exact text in the 1.5.20 binary's string table. Its live
// layout has not been captured (an isolated gateway rig never shows it), so the hold below is deliberately narrow: the
// exact line, on its own row at column 0-1 (agy indents reply text two columns; a ">" row is the prompt echo or a draft;
// a "▸" row is a queued message), optionally after one glyph, among the last rows of the screen, outside any code fence,
// and with no active working row below it.
const AGY_RETRY_PROMPT = "Press enter to retry your last message, or esc to dismiss";
const AGY_RETRY_PROMPT_ROW = new RegExp(`^ ?(?:[^\\p{L}\\p{N}\\s>▸]\\s+)?${AGY_RETRY_PROMPT.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}[ \\t]*$`, "u");
const AGY_RETRY_PROMPT_TAIL_ROWS = 8;
function agyRetryPromptLocate(pane: string): { rows: string[]; at: number } | null {
  const rows = pane.replace(/\r/g, "").split("\n");
  const nonBlank: number[] = [];
  for (let i = rows.length - 1; i >= 0 && nonBlank.length < AGY_RETRY_PROMPT_TAIL_ROWS; i--) if (rows[i]!.trim()) nonBlank.push(i);
  const at = nonBlank.find(i => AGY_RETRY_PROMPT_ROW.test(rows[i]!));
  if (at === undefined) return null;
  if (rows.slice(at + 1).some(row => AGY_MODEL_RESOLVE_ACTIVE_ROW.test(row))) return null;
  if (agyInOpenFence(rows, at)) return null;
  return { rows, at };
}
function agyRetryPromptActive(pane: string): boolean {
  return agyRetryPromptLocate(pane) !== null;
}
/**
 * M-5656: remote card for agy's error-retry prompt ("Press enter to retry your last message, or esc to dismiss").
 * Offers Retry (Enter) and Dismiss (Escape) to a verified human admin. Refuses to build a card when a non-empty draft
 * sits in a composer box below the prompt so Enter can never submit an unrelated draft.
 */
export function agyRetryPromptCard(pane: string): RemoteQuestionCard | null {
  if (pane.length > SELECTION_REQUEST_MAX) return null;
  const text = pane.replace(AGY_ANSI, "").replace(/\r/g, "");
  if (AGY_CTRL_CHARS.test(text)) return null;
  const hit = agyRetryPromptLocate(text);
  if (!hit) return null;
  const { rows, at } = hit;
  // If a composer box sits below the retry prompt, ensure it holds no human draft before offering Enter.
  const belowRule = rows.slice(at + 1).findIndex(r => AGY_RULE_ROW.test(r.trimEnd()));
  if (belowRule >= 0) {
    const start = at + 1 + belowRule;
    const endOff = rows.slice(start + 1).findIndex(r => AGY_RULE_ROW.test(r.trimEnd()));
    const boxRows = endOff >= 0 ? rows.slice(start + 1, start + 1 + endOff) : rows.slice(start + 1);
    for (const r of boxRows) {
      const m = /^>[ \t]*(.*)$/.exec(r.trimEnd());
      if (m && m[1] !== "" && !AGY_COMPOSER_PLACEHOLDERS.has(m[1]!)) return null;
      if (!m && r.trim() !== "") return null;
    }
  }
  // Walk upward for the error context above the prompt, skipping an empty composer box directly above a footer prompt.
  let idx = at - 1;
  while (idx >= 0 && rows[idx]!.trim() === "") idx--;
  if (idx >= 2 && AGY_RULE_ROW.test(rows[idx]!.trimEnd())) {
    let topRule = idx - 1;
    let emptyBox = true;
    while (topRule >= 0 && !AGY_RULE_ROW.test(rows[topRule]!.trimEnd())) {
      const t = rows[topRule]!.trimEnd();
      const m = /^>[ \t]*(.*)$/.exec(t);
      if (m) { if (m[1] !== "" && !AGY_COMPOSER_PLACEHOLDERS.has(m[1]!)) emptyBox = false; }
      else if (t.trim() !== "") emptyBox = false;
      topRule--;
    }
    if (topRule >= 0 && AGY_RULE_ROW.test(rows[topRule]!.trimEnd()) && emptyBox) idx = topRule - 1;
    else if (!emptyBox) return null; // Non-empty draft above a footer retry prompt: fail closed.
  }
  const context: string[] = [];
  for (let i = idx, blanks = 0; i >= 0 && context.length < 6; i--) {
    const raw = rows[i]!.trimEnd();
    if (raw.trim() === "") { if (context.length > 0 && ++blanks >= 2) break; continue; }
    blanks = 0;
    if (AGY_RULE_ROW.test(raw) || AGY_CARD_BOX_EDGE.test(raw) || /^>/.test(raw)) break;
    context.push(raw.trim());
  }
  context.reverse();
  const questionLines = [...context, AGY_RETRY_PROMPT];
  const identity = `agy-retry:${createHash("sha256").update(JSON.stringify(["agy-retry", ...questionLines])).digest("hex")}`;
  return {
    kind: "question", identity, title: "Antigravity", question: questionLines.join("\n"), page: "options",
    options: [
      { n: 1, title: t("agy.retry_prompt.retry"), recommended: false, description: null, submitKey: "Enter" },
      { n: 2, title: t("agy.retry_prompt.dismiss"), recommended: false, description: null, submitKey: "Escape" },
    ],
    freeText: false, cursor: null, typed: null, rowWidth: 0, noSkip: true, webOnly: true, humanOnly: true,
  };
}

/**
 * M-4782: agy 1.6.0's model-resolution failure. Its binary holds "Failed to resolve model selection %q." beside
 * "Current override: %s (not in catalog)" and "Press Enter to retry or Esc to close.". The isolated 1.6.0 rig never showed
 * it (a --model the catalog does not list, and a --model launch while the catalog request fails, both only warn and fall
 * back), so its layout is not captured and the reader is narrow, as M-3933's: the exact footer line on its own row among
 * the last rows of the screen, outside a code fence, with the "Failed to resolve model selection "<model>"." row a few rows
 * above it. AgEnD never answers it: deliveries are held, and Needs you names the model, with Retry (Enter) and Close (Esc)
 * for the person to choose.
 * Prism on #5492: a queued message is painted `▸ <text>`, so the optional leading glyph never takes `▸` (a person's queued
 * text that reads like the screen is not it); and a working row (or "esc to cancel") anywhere below the pair means agy is
 * busy (so is a "Press up to edit queued messages" footer), so the pair is stale or quoted and is not the live
 * screen (a Close there would interrupt the turn).
 */
// 1.6.7 lowercases shortcut labels. Match the two shipped spellings at both gates.
const AGY_MODEL_RESOLVE_FOOTER = /Press Enter to retry or Esc to close\.|Press enter to retry or esc to close\./;
const AGY_MODEL_RESOLVE_FOOTER_ROW = new RegExp(`^ ?(?:[^\\p{L}\\p{N}\\s>▸]\\s+)?(?:${AGY_MODEL_RESOLVE_FOOTER.source})[ \\t]*$`, "u");
const AGY_MODEL_RESOLVE_HEAD_ROW = /^ ?(?:[^\p{L}\p{N}\s>▸]\s+)?Failed to resolve model selection "([^"\n]{1,120})"\.[ \t]*$/u;
const AGY_MODEL_RESOLVE_GAP_ROWS = 6;
const AGY_MODEL_RESOLVE_ACTIVE_ROW = /^(?:[\u2800-\u28FF][ \t]+\p{L}[^\n]*?(?:…|\.\.\.)|[ \t]*[·✢✶✻✽][ \t]+\p{L}[^\n]*(?:…|\.\.\.)|esc to cancel\b| {0,2}(?:Press up to edit queued messages|press ↑ to edit queued messages)\b)/u;
export function agyModelResolvePrompt(pane: string): { model: string; line: string } | null {
  const rows = pane.replace(/\r/g, "").split("\n");
  const nonBlank: number[] = [];
  for (let i = rows.length - 1; i >= 0 && nonBlank.length < AGY_RETRY_PROMPT_TAIL_ROWS; i--) if (rows[i]!.trim()) nonBlank.push(i);
  const at = nonBlank.find(i => AGY_MODEL_RESOLVE_FOOTER_ROW.test(rows[i]!));
  if (at === undefined) return null;
  let head: RegExpExecArray | null = null, headRow = -1;
  for (let i = at - 1; i >= Math.max(0, at - AGY_MODEL_RESOLVE_GAP_ROWS); i--) { head = AGY_MODEL_RESOLVE_HEAD_ROW.exec(rows[i]!); if (head) { headRow = i; break; } }
  if (!head) return null;
  // Active work below the pair: agy's working row (a spinner frame + verb + ellipsis) or its busy footer.
  if (rows.slice(headRow + 1).some(row => AGY_MODEL_RESOLVE_ACTIVE_ROW.test(row))) return null;
  let fence: string | null = null;
  for (const row of rows.slice(0, headRow)) {
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(row)?.[1];
    if (!marker) continue;
    if (fence === null) fence = marker;
    else if (marker[0] === fence[0] && marker.length >= fence.length) fence = null;
  }
  return fence === null ? { model: head[1]!, line: rows[headRow]!.trim() } : null;
}
/** The person's choice on Needs you: Retry (Enter) or Close (Esc). The question is agy's own line, which names the model. */
export function agyModelResolveCard(pane: string): RemoteQuestionCard | null {
  const m = agyModelResolvePrompt(pane);
  if (!m || /[\x00-\x08\x0b-\x1f\x7f\x1b]/.test(m.line)) return null;
  return {
    kind: "question", identity: `agy-model-resolve\n${m.model}`, title: "Antigravity", question: m.line, page: "options",
    options: [
      { n: 1, title: t("agy.model_resolve.retry"), recommended: false, description: null, submitKey: "Enter" },
      { n: 2, title: t("agy.model_resolve.close"), recommended: false, description: null, submitKey: "Escape" },
    ],
    freeText: false, cursor: null, typed: null, rowWidth: 0, noSkip: true, webOnly: true, humanOnly: true,
  };
}

// M-4646: agy 1.5.32's approval. The binary's string table has several allow and deny families (a tool call, a
// command, a URL, and the always-allow / always-deny rows). Its changelog resets the selection and waits before
// accepting a key when a pending approval rotates in. The live rows have not been captured (the account is
// rate-limited), so a row matches when it starts with one of those families. An unselected option is indented two
// columns, the same as reply text, so a copy is recognised by what follows it: a composer or more transcript. A
// copy inside a code fence is ignored. AgEnD sends no key.
// M-5154: agy 1.6.2 adds "Yes, allow until Exit", a session-long allow. It is its own row so a once-allow
// match cannot treat it as "Yes, allow …". The screen is still held. That row is never a key.
const AGY_PERMISSION_SESSION_ALLOW_ROW = /^ {0,2}(?:[>❯›] )?(?:\d{1,2}\. )?Yes, allow until\b/;
const AGY_PERMISSION_ALLOW_ROW = /^ {0,2}(?:[>❯›] )?(?:\d{1,2}\. )?(?:Yes, allow (?!until\b)|Yes, run |Yes, and always allow |Yes, grant permission|Yes, approve)/;
const AGY_PERMISSION_DENY_ROW = /^ {0,2}(?:[>❯›] )?(?:\d{1,2}\. )?(?:No, and always deny |No, deny|No, decline|No, cancel)/;
const AGY_PERMISSION_OPTION_ROW = /^ {0,2}(?:([>❯›]) )?(?:(\d{1,2})\. )?((?:Yes, allow |Yes, allow until\b|Yes, run |Yes, and always allow |Yes, grant permission|Yes, approve|No, and always deny |No, deny|No, decline|No, cancel)[^\n]*)$/;
const AGY_PERMISSION_TAIL_ROWS = 12;
function agyPermissionPromptActive(pane: string): boolean {
  const rows = pane.replace(/\r/g, "").split("\n");
  const nonBlank: number[] = [];
  for (let i = rows.length - 1; i >= 0 && nonBlank.length < AGY_PERMISSION_TAIL_ROWS; i--) if (rows[i]!.trim()) nonBlank.push(i);
  const allow = nonBlank.find(i => AGY_PERMISSION_ALLOW_ROW.test(rows[i]!) || AGY_PERMISSION_SESSION_ALLOW_ROW.test(rows[i]!));
  const deny = nonBlank.find(i => AGY_PERMISSION_DENY_ROW.test(rows[i]!));
  if (allow === undefined || deny === undefined || allow > deny || deny - allow > 8) return false;
  // A composer or more transcript under the options means this is a quote, not the live approval.
  const after = rows.slice(deny + 1).filter(row => row.trim() !== "");
  const hint = (row: string) => /Navigate|Confirm|·/.test(row);
  const footer = (row: string) => hint(row) || /^\? for shortcuts/.test(row.trim()) || /^Context \d+% used/.test(row.trim())
    || /^esc to cancel\b/.test(row.trim()) || /^[ \t]{20,}\S/.test(row);
  if (after.length > 2 || !after.every((row, i) => (i === after.length - 1 ? footer(row) : hint(row)))) return false;
  return !agyInOpenFence(rows, allow);
}
/**
 * M-5656: remote card for agy 1.6.4's unwrapped numbered permission prompt ("Requesting permission for:" ...
 * "Run this command?"). Stricter than the hold: requires sequential numbered options (1..N) with exactly one cursor,
 * a full-width "esc to cancel" footer or measured width for the strict Context layout, and an explicit full-width
 * column-0 `─` border within 40 rows (excluding forged 114-col wrapped rules even if the real heading scrolled off).
 * Require the first non-blank row below the border
 * = "Requesting permission for:", last non-blank row before options = "Run this command?", every command row strictly between them indented by at least 3 spaces (real agy 1.6.4 wraps
 * >114-col lines at column 0 — any column-0 row returns null so wrapped or forged commands offer zero approving
 * buttons and stay held for the dashboard/terminal), no duplicate heading, no collapsed `… +N lines` block, and strict
 * SHA-256 identity binding (cursor excluded). Always humanOnly + webOnly.
 */
export function agyPermissionCard(pane: string, columns?: number): RemoteQuestionCard | null {
  if (pane.length > SELECTION_REQUEST_MAX) return null;
  const text = pane.replace(AGY_ANSI, "").replace(/\r/g, "");
  if (AGY_CTRL_CHARS.test(text) || !agyPermissionPromptActive(text)) return null;
  const rows = text.split("\n").map(r => r.trimEnd());
  const nonBlank: number[] = [];
  for (let i = rows.length - 1; i >= 0 && nonBlank.length < AGY_PERMISSION_TAIL_ROWS; i--) if (rows[i]!.trim()) nonBlank.push(i);
  const lastOpt = nonBlank.find(i => AGY_PERMISSION_OPTION_ROW.test(rows[i]!));
  if (lastOpt === undefined) return null;
  let firstOpt = lastOpt;
  while (firstOpt > 0) {
    const prev = rows[firstOpt - 1]!;
    if (AGY_PERMISSION_OPTION_ROW.test(prev)) { firstOpt--; continue; }
    // Allow an indented wrapped continuation line between recognized option rows.
    if (/^ {5,}\S/.test(prev) && firstOpt > 1 && AGY_PERMISSION_OPTION_ROW.test(rows[firstOpt - 2]!)) { firstOpt--; continue; }
    break;
  }
  const options: RemoteCardOption[] = [];
  const rawOptionRows: string[] = [];
  let cursor: number | null = null;
  let hasAllow = false, hasDeny = false;
  let numbered: boolean | null = null;
  for (let i = firstOpt; i <= lastOpt; i++) {
    const row = rows[i]!;
    const m = AGY_PERMISSION_OPTION_ROW.exec(row);
    if (!m) {
      if (options.length > 0 && /^ {5,}\S/.test(row) && !row.includes("…")) {
        options[options.length - 1]!.title += ` ${row.trim()}`;
        rawOptionRows.push(row);
        continue;
      }
      return null; // Blank or unknown row inside the option block: fail closed.
    }
    const isNum = m[2] !== undefined;
    if (numbered === null) numbered = isNum;
    else if (numbered !== isNum) return null; // Mixed numbered/unnumbered: fail closed.
    if (isNum && Number(m[2]) !== options.length + 1) return null; // Non-sequential numbering: fail closed.
    const label = m[3]!.trimEnd();
    if (!label || label.includes("…")) return null;
    if (m[1]) {
      if (cursor !== null) return null; // Doubled cursor: fail closed.
      cursor = options.length;
    }
    if (AGY_PERMISSION_ALLOW_ROW.test(row) || AGY_PERMISSION_SESSION_ALLOW_ROW.test(row)) hasAllow = true;
    if (AGY_PERMISSION_DENY_ROW.test(row)) hasDeny = true;
    options.push({ n: options.length + 1, title: label, recommended: false, description: null });
    rawOptionRows.push(row.replace(/^([ ]{0,2})[>❯›] /, "$1  "));
  }
  if (!hasAllow || !hasDeny || cursor === null || numbered !== true || options.length < 2 || options.length > 8) return null;
  // Require a full-pane-width "esc to cancel" footer row below the options (with right-aligned mode/model text after
  // at least two spaces, and no row in the capture wider than that footer), plus a full-width column-0 rule border at
  // least as wide as that footer row. Real agy 1.6.4 wraps long commands at <=114 cols while its own rule and footer
  // span the full 120-col pane; rejecting bare or short footers closes Pane 6/7 even when the real heading scrolled
  // off the top or the footer omits right-end text.
  const escFooter = rows.slice(lastOpt + 1).find(r => /^esc to cancel {2,}\S/.test(r));
  // The statusLine hook replaces the full footer with "Context N% used". For the strict two-choice
  // prompt only, use independent geometry instead. Never infer width from a potentially wrapped command.
  if (!escFooter) {
    const tail = rows.slice(lastOpt + 1).filter(r => r.trim());
    if (options.length !== 2 || options[0]!.title !== "Yes, run command" || options[1]!.title !== "No, cancel"
      || tail.length !== 2
      || !/^  ↑\/↓ [Nn]avigate · tab [Aa]mend · ctrl\+g edit\/expand command$/.test(tail[0]!)
      || !/^Context (?:100|[1-9]?\d)% used$/.test(tail[1]!)) return null;
  }
  const footerWidth = escFooter?.length ?? columns;
  if (!footerWidth || !Number.isSafeInteger(footerWidth)) return null;
  const maxRowWidth = rows.reduce((w, r) => Math.max(w, r.length), 0);
  if (footerWidth < maxRowWidth) return null;
  let border = -1;
  const minRow = Math.max(0, firstOpt - 40);
  for (let i = firstOpt - 1; i >= minRow; i--) {
    if (AGY_CARD_BORDER.test(rows[i]!) || AGY_CARD_BOX_EDGE.test(rows[i]!)) { border = i; break; }
  }
  if (border < 0 || !AGY_RULE_ROW.test(rows[border]!) || rows[border]!.length < footerWidth) return null;
  if (!escFooter && rows[border - 1] !== "Command") return null;
  if (agyInOpenFence(rows, border)) return null;
  const rawBody = rows.slice(border + 1, firstOpt);
  const firstBodyIndex = rawBody.findIndex(r => r.trim() !== "");
  let lastBodyIndex = rawBody.length - 1;
  while (lastBodyIndex >= 0 && rawBody[lastBodyIndex]!.trim() === "") lastBodyIndex--;
  if (firstBodyIndex < 0 || lastBodyIndex <= firstBodyIndex) return null;
  if (!/^Requesting permission for:[ \t]*$/.test(rawBody[firstBodyIndex]!)) return null;
  if (!/^Run this command\?[ \t]*$/.test(rawBody[lastBodyIndex]!)) return null;
  // Reject ambiguous captures where a command echoes/wraps a second "Requesting permission for:" heading.
  let headingCount = 0;
  for (let i = 0; i < firstOpt; i++) {
    if (/^[ \t]*Requesting permission for:[ \t]*$/.test(rows[i]!)) headingCount++;
  }
  if (headingCount !== 1) return null;
  // Real agy 1.6.4 indents every unwrapped command row by 3 spaces, while wrapped continuations of >114-col lines
  // start at column 0. Refuse any card when any command row between heading and question does not start with 3 spaces,
  // so wrapped commands (and any column-0 text that could fake a heading/rule) stay held for the dashboard/terminal.
  const commandLines = rawBody.slice(firstBodyIndex + 1, lastBodyIndex).filter(r => r.trim() !== "");
  if (commandLines.length === 0 || commandLines.some(r => !/^   /.test(r))) return null;
  if (rawBody.some(r => AGY_COLLAPSED_LINES.test(r))) return null;
  const question = rawBody.map(r => r.trim()).filter(Boolean).join("\n");
  if (!question) return null;
  const identity = `agy-permission:${createHash("sha256").update(JSON.stringify(["agy-permission", ...rawBody, ...rawOptionRows])).digest("hex")}`;
  return {
    kind: "question", identity, title: "Antigravity", question, page: "options",
    options, freeText: false, cursor, typed: null, rowWidth: 0, noSkip: true, webOnly: true, humanOnly: true,
  };
}

// M-3143: exact title and option arguments recovered offline from agy 1.5.9.
// A narrow pane can split any label across physical rows; capture-pane can also
// trim whitespace at a wrap. Preserve the original row structure for quote and
// current-screen checks, then compare the menu with its whitespace removed.
const AGY_FEEDBACK_SURVEY_TITLE = "How's the CLI experience so far? Help us improve:";
function agyFeedbackSurveyActive(pane: string): boolean {
  const rows = pane.replace(/\r/g, "").split("\n");
  let start = -1;
  for (let i = rows.length - 1; i >= 0; i--) {
    // agy indents ordinary reply text two columns. Never flatten that into UI.
    if (/^ ?How's /.test(rows[i]!)) { start = i; break; }
  }
  if (start < 0) return false;
  let fence: string | null = null;
  for (const row of rows.slice(0, start)) {
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(row)?.[1];
    if (marker) {
      if (fence === null) fence = marker;
      else if (marker[0] === fence[0] && marker.length >= fence.length) fence = null;
    }
  }
  if (fence !== null) return false;
  const below = rows.slice(start);
  const tailStart = below.findIndex(row => /^(?:─{20,}[ \t]*|Context \d+% used[ \t]*|\? for shortcuts[^\n]*)$/.test(row));
  const menu = (tailStart < 0 ? below : below.slice(0, tailStart)).filter(row => row.trim() !== "");
  if (menu.length > 8) return false;
  if (tailStart >= 0) {
    const tail = below.slice(tailStart).join("\n").trimEnd();
    const footer = /^(?:Context \d+% used|\? for shortcuts[^\n]*)\s*$/;
    const composer = /^─{20,}[ \t]*\n>[ \t]*\n─{20,}[ \t]*(?:\n(?:Context \d+% used|\? for shortcuts[^\n]*))?\s*$/;
    if (!footer.test(tail) && !composer.test(tail)) return false;
  }
  const flat = menu.join("").replace(/[ \t]/g, "");
  const title = AGY_FEEDBACK_SURVEY_TITLE.replace(/[ \t]/g, "");
  // All four numeric tokens and the first three labels must be visible. Only
  // the final Skip label may be clipped; a partial/missing [0] is never enough.
  return flat.startsWith(title) && /^\[1\]Good\[2\]Fine\[3\]Bad\[0\](?:S|Sk|Ski|Skip)?$/.test(flat.slice(title.length));
}

/**
 * agy 1.5.9's empty Auto-mode composer (M-3116 screenshot): the mode hint is a
 * placeholder after `>`, not submitted input. Anchor the entire box and its
 * optional context footer to the pane end: a draft, quoted box or picker below
 * it is not a ready prompt. The working-row veto still takes precedence.
 */
const AGY_AUTO_MODE_COMPOSER = /^─{20,}[ \t]*\r?\n> Auto mode: edits & safe commands auto-approved \(shift\+tab to cycle\)[ \t]*\r?\n─{20,}[ \t]*(?:\r?\nContext \d+% used[ \t]*)?\s*(?![\s\S])/m;

/**
 * #4948: agy's live input box, read structurally, so a delivery's unique id seen OUTSIDE it is a human-receipt proof and
 * one still INSIDE it is a strand. Captured live on agy 1.5.25 (two fleet panes, read-only) and on an isolated gateway rig
 * (tests/fixtures/agy-1.5.25-input-4948):
 *
 *   ──────────────────────────────          the box's top rule (full width)
 *   > first row of the draft                 `>` row: the draft, or a mode placeholder when empty
 *     a wrapped or pasted continuation row   two-column indent
 *   ──────────────────────────────          the bottom rule, as wide as the top one
 *   ? for shortcuts            rig-model     at most one footer row, then only blank rows to the pane's end
 *
 * An echoed message also opens with a rule. Only known running-status panels (#5345, M-5538) and the optional footer
 * may follow the live box. Anything else at the bottom — a picker, a survey, the retry prompt, an unknown row — is no
 * box this reader can vouch for: null, and the daemon treats the screen as unreadable (never as proof).
 */
const AGY_RULE_ROW = /^─{20,}$/;
const AGY_RUNNING_ROW = /^  ● \[(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d\] \S.* running$/;
/** M-5538: a subagent's row in the same panel, `  ● Agent(type: task) · model  what it does... · 1m7s` (325 real rows, all of this form). */
const AGY_SUBAGENT_ROW = /^  ● Agent\([^:()]+: .*\) · \S.* · (?:\d+h)?(?:\d+m)?\d+s$/;
/** M-5538: the panel's last row when more is running than it lists (it shows three): `  ↓ 2 more`. */
const AGY_PANEL_MORE_ROW = /^  ↓ \d+ more$/;
/** The footer row under the box: agy's own hints (idle, busy, a held queue) or AgEnD's statusLine, with the model label
 *  right-aligned after them, or the label alone. */
const AGY_FOOTER_ROW = /^(?:(?:\? for shortcuts|esc to cancel| {0,2}(?:Press up to edit queued messages|press ↑ to edit queued messages)|Context \d+% used)(?: {2,}\S.*)?| {20,}\S.*)$/;
/** agy holds messages sent during a turn in its own queue (`▸ <first row>... (alt+m to send immediately)` above the box)
 *  and says so in the box's footer. */
const AGY_QUEUED_FOOTER_ROW = /^ {0,2}(?:Press up to edit queued messages|press ↑ to edit queued messages)(?: {2,}\S.*)?$/;
/** The empty composer's mode placeholders, from agy 1.5.25's string table. */
const AGY_COMPOSER_PLACEHOLDERS = new Set([
  "Auto mode: edits & safe commands auto-approved (shift+tab to cycle)",
  "Plan mode: research & plan only (shift+tab to cycle)",
  "Accept-edits mode: file edits auto-approved (shift+tab to cycle)",
  "Best-of-N mode: parallel arms, /model to pick models (shift+tab to cycle)",
]);
/** A long paste shows collapsed in the box (1.5.25: `[Pasted text #1 +42 lines]`; the string table also has a chars form). */
const AGY_COLLAPSED_PASTE = /\[Pasted text #\d+ (?:\+\d+ lines?|\d+ chars)\]/g;
const AGY_BOX_MAX_ROWS = 40;

/**
 * M-4946: agy 1.6.1's interactive quota-limit menu, painted directly below the empty composer box
 * (captured live from agy-opus-開發-t590960, 2026-12-21):
 *
 *   Antigravity CLI  quota limit reached
 *   Quota limit reached  (Google AI Ultra)
 *
 *   > Upgrade your plan
 *     Higher rate limits and faster quota refreshes
 *     Use AI credits          (or: Add AI credits)
 *     ...
 *     Switch model
 *     Continue with another available model (/model)
 *     Not now
 *     Wait until quota resets Dec 28 at 1:07 AM
 *
 *   Keyboard: ↑/↓ Navigate  enter Select  esc Close
 *   Context 30% used
 *
 * Because the empty `>` composer stays above this menu, bare `^>\s*$` matched getReadyPattern() and
 * an idle delivery's Enter selected `> Upgrade your plan` (`/upgrade`). Bottom-anchored and fenced so
 * quoted prose in replies never matches.
 */
const AGY_QUOTA_MENU_LEGEND = /^Keyboard:\s*↑\/↓\s*Navigate\s+enter\s+Select\s+esc\s+Close$/;
const AGY_QUOTA_MENU_TITLE = /^ ?(?:Quota limit reached|Out of AI credits|Upgrade to keep going)(?:\s+\([^)\n]+\))?$/;
const AGY_QUOTA_MENU_CURSOR = /^ {0,2}[>❯›] \S/;
type AgyQuotaMenuOptionKind = "upgrade" | "learn-more" | "use-credits" | "add-credits" | "switch-model" | "not-now";
// M-5845: exact option and subtitle literals from agy 1.6.1–1.6.5's limit_options modal. Every non-blank row between
// title and keyboard legend must match a known option or its own known subtitle; any unrecognized option or row fails
// closed (Rule 12 hold: no keys pressed, Escape included) because unselected options and subtitles share 2-space indent.
const AGY_QUOTA_MENU_OPTIONS: ReadonlyArray<{
  kind: AgyQuotaMenuOptionKind;
  option: RegExp;
  subtitle?: RegExp;
}> = [
  {
    kind: "upgrade",
    option: /^ {0,2}(?:[>❯›] )?Upgrade your plan$/,
    subtitle: /^  (?:Higher rate limits and faster quota refreshes|Subscribe to a paid consumer plan to unlock access)$/,
  },
  {
    kind: "learn-more",
    option: /^ {0,2}(?:[>❯›] )?Learn more$/,
  },
  {
    kind: "use-credits",
    option: /^ {0,2}(?:[>❯›] )?Use AI credits$/,
    subtitle: /^  (?:Use existing AI credits when plan quota runs out|You have \d+ AI credits? available)$/,
  },
  {
    kind: "add-credits",
    option: /^ {0,2}(?:[>❯›] )?Add AI credits$/,
    subtitle: /^  Purchase top-up credits in your browser$/,
  },
  {
    kind: "switch-model",
    option: /^ {0,2}(?:[>❯›] )?Switch model$/,
    subtitle: /^  Continue with another available model \(\/model\)$/,
  },
  {
    kind: "not-now",
    option: /^ {0,2}(?:[>❯›] )?Not now$/,
    subtitle: /^  Wait until quota resets \S.*$/,
  },
];
const AGY_QUOTA_MENU_MAX_ROWS = 18;
const AGY_QUOTA_MENU_FOOTER = /^(?:Context \d+% used|\? for shortcuts.*| {20,}\S.*)$/;

export function agyQuotaLimitDialogActive(pane: string): boolean {
  const rows = pane.replace(/\r/g, "").split("\n").map(r => r.trimEnd());
  // Walk from bottom: skip blank lines and at most one optional status footer row to reach the keyboard legend.
  let legend = -1;
  let sawFooter = false;
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i]!;
    if (row === "") continue;
    if (AGY_QUOTA_MENU_LEGEND.test(row)) { legend = i; break; }
    if (sawFooter || !AGY_QUOTA_MENU_FOOTER.test(row)) return false;
    sawFooter = true;
  }
  if (legend < 2) return false;
  // Find the recovery menu title within AGY_QUOTA_MENU_MAX_ROWS rows above the legend, with no composer rule below it.
  let title = -1;
  for (let i = legend - 1; i >= Math.max(0, legend - AGY_QUOTA_MENU_MAX_ROWS); i--) {
    if (AGY_RULE_ROW.test(rows[i]!)) return false;
    if (AGY_QUOTA_MENU_TITLE.test(rows[i]!)) { title = i; break; }
  }
  if (title < 0) return false;
  const body = rows.slice(title + 1, legend).filter(r => r !== "");
  if (body.length === 0) return false;
  let cursorCount = 0;
  let lastOption: (typeof AGY_QUOTA_MENU_OPTIONS)[number] | null = null;
  let sawSubtitleForLast = false;
  let sawNotNow = false;
  const seenKinds = new Set<AgyQuotaMenuOptionKind>();
  for (const row of body) {
    const matched = AGY_QUOTA_MENU_OPTIONS.find(spec => spec.option.test(row));
    if (matched) {
      // "Not now" is always the final option; no duplicate option kinds allowed.
      if (sawNotNow || seenKinds.has(matched.kind)) return false;
      seenKinds.add(matched.kind);
      if (AGY_QUOTA_MENU_CURSOR.test(row)) cursorCount++;
      if (matched.kind === "not-now") sawNotNow = true;
      lastOption = matched;
      sawSubtitleForLast = false;
      continue;
    }
    if (lastOption?.subtitle && !sawSubtitleForLast && !AGY_QUOTA_MENU_CURSOR.test(row) && lastOption.subtitle.test(row)) {
      sawSubtitleForLast = true;
      continue;
    }
    // Rule 12: any unrecognized option or row fails closed so no key is pressed (Escape included).
    return false;
  }
  if (!sawNotNow || cursorCount !== 1) return false;
  // Reject quoted menus inside markdown code fences.
  return !agyInOpenFence(rows, title);
}

/** Extract the reset phrase from agy 1.6.1's quota-limit menu or warning line, if present. */
export function agyQuotaLimitReset(pane: string): QuotaReset | undefined {
  const clean = pane.replace(/\r/g, "");
  const menuMatches = [...clean.matchAll(/Wait until quota resets[ \t]+([^\n]+)/gi)];
  const warnMatches = [...clean.matchAll(/^ ?⚠ You've reached your (?:[^\n]{1,80}? )?quota limit\.\s*Resets[ \t]+([^.\n]+)/gmi)];
  const raw = (menuMatches.at(-1)?.[1] ?? warnMatches.at(-1)?.[1])?.trim().replace(/\.$/, "");
  if (!raw) return undefined;
  return /^in\s+/i.test(raw) ? { in: raw.replace(/^in\s+/i, "") } : { at: raw };
}

function isOutsideCodeFence(rows: readonly string[], limit: number): boolean {
  let fence: string | null = null;
  for (let i = 0; i < limit; i++) {
    const m = rows[i]!.match(/^\s*(`{3,}|~{3,})/);
    if (!m) continue;
    const marker = m[1]!;
    if (fence === null) fence = marker;
    else if (marker[0] === fence[0] && marker.length >= fence.length) fence = null;
  }
  return fence === null;
}

function parseAgyComposerBox(rows: readonly string[], top: number, bottom: number): InputBox | null {
  const lines: string[] = [];
  for (let i = top + 1; i < bottom; i++) {
    const row = rows[i]!;
    if (i === top + 1) {
      const prompt = /^>(?: (.*))?$/.exec(row);
      if (!prompt) return null;
      lines.push(prompt[1] ?? "");
    } else if (row === "") lines.push("");
    else if (row.startsWith("  ")) lines.push(row.slice(2));
    else return null;
  }
  let text = lines.join("\n").trimEnd();
  if (lines.length === 1 && AGY_COMPOSER_PLACEHOLDERS.has(text)) text = "";
  return { text, collapsedPastes: text.match(AGY_COLLAPSED_PASTE)?.length ?? 0 };
}

/**
 * M-4946: fallback reader for agyInputDraft when an overlay (such as agy 1.6.1's slash-command autocomplete dropdown
 * painted below `/upgrade`) sits below the composer so locateAgyInputBox returns null. Scans bottom-up near the end of
 * the pane for an occupied composer frame (matching rule pair, `>` prompt row, non-placeholder text) outside a code
 * fence so Daemon.clearRestoredInputDraft explicitly classifies it as `foreign-draft` while idleComposerReady stays false.
 */
function locateAgyOccupiedComposerAboveOverlay(pane: string): InputDraft | null {
  const rows = pane.replace(/\r/g, "").split("\n").map(row => row.trimEnd());
  let end = rows.length - 1;
  while (end >= 0 && rows[end] === "") end--;
  if (end < 2) return null;
  const nonEmptyFloor = Math.max(0, end - 24);
  for (let bottom = end; bottom >= nonEmptyFloor + 2; bottom--) {
    if (!AGY_RULE_ROW.test(rows[bottom]!)) continue;
    let top = bottom - 1;
    while (top >= 0 && !AGY_RULE_ROW.test(rows[top]!)) {
      if (bottom - top > AGY_BOX_MAX_ROWS) { top = -1; break; }
      top--;
    }
    if (top < 0 || bottom - top < 2 || rows[top] !== rows[bottom]) continue;
    if (!isOutsideCodeFence(rows, top)) continue;
    const box = parseAgyComposerBox(rows, top, bottom);
    if (!box) continue;
    if (box.text === "" && box.collapsedPastes === 0) return null;
    return { rows: box.text.split("\n"), width: rows[top]!.length };
  }
  return null;
}

/** The rows between two rules are agy's panel of running work: commands, timers and subagents in any order, then the count. */
function isAgyRunningPanel(rows: readonly string[]): boolean {
  const listed = rows.length > 1 && AGY_PANEL_MORE_ROW.test(rows.at(-1)!) ? rows.slice(0, -1) : rows;
  return listed.every(row => AGY_RUNNING_ROW.test(row) || AGY_SUBAGENT_ROW.test(row));
}

function locateAgyInputBox(pane: string): { box: InputBox; rows: string[]; top: number; width: number } | null {
  if (agyFeedbackSurveyActive(pane) || agyRetryPromptActive(pane) || agyPermissionPromptActive(pane)
    || agyModelResolvePrompt(pane) !== null || agyQuotaLimitDialogActive(pane)) return null;
  const rows = pane.replace(/\r/g, "").split("\n").map(row => row.trimEnd());
  let bottom = -1, footer: string | null = null;
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i]!;
    if (row === "") continue;
    if (AGY_RULE_ROW.test(row)) { bottom = i; break; }
    if (footer !== null || !AGY_FOOTER_ROW.test(row)) return null;
    footer = row;
  }
  // agy 1.5.31 shares a running panel's top rule with the block above it.
  // Skip a complete panel only. A draft can itself end in a status-shaped line.
  let top: number;
  for (;;) {
    if (bottom < 2) return null;
    top = bottom - 1;
    while (top >= 0 && !AGY_RULE_ROW.test(rows[top]!)) {
      if (bottom - top > AGY_BOX_MAX_ROWS) return null;
      top--;
    }
    if (top < 0 || bottom - top < 2 || rows[top] !== rows[bottom]) return null;
    if (rows[top + 1]!.startsWith(">")) break;
    if (!isAgyRunningPanel(rows.slice(top + 1, bottom))) return null;
    bottom = top;
  }
  const box = parseAgyComposerBox(rows, top, bottom);
  if (!box) return null;
  if (footer !== null && AGY_QUEUED_FOOTER_ROW.test(footer)) box.queued = true;
  return { box, rows, top, width: rows[top]!.length };
}

/** #4948: what agy's live input box holds, or null when the bottom of the screen is not that box. */
export function readAgyInputBox(pane: string): InputBox | null {
  return locateAgyInputBox(pane)?.box ?? null;
}

/**
 * M-4946: agy's live composer draft for Daemon.clearRestoredInputDraft (#829). Returns `{ rows: [], width }` when
 * empty at the bottom of the screen, `{ rows, width }` when occupied (including prefilled text or `/upgrade` with
 * agy's slash-command suggestion dropdown open below the composer), and null when no occupied composer box is present.
 */
export function agyInputDraft(pane: string): InputDraft | null {
  const found = locateAgyInputBox(pane);
  if (!found) return locateAgyOccupiedComposerAboveOverlay(pane);
  if (found.box.text === "" && found.box.collapsedPastes === 0) return { rows: [], width: found.width };
  return { rows: found.box.text.split("\n"), width: found.width };
}

/**
 * M-4946: whether `draft` shows `text` (one of AgEnD's own pastes in this spawn generation), allowing agy's 2-column
 * prefix wrapping (`width - 2` usable columns). A collapsed paste or foreign text (e.g. `/upgrade` or a human draft)
 * returns false so delivery never clears or submits text AgEnD did not type.
 */
export function agyDraftShows(draft: InputDraft, text: string): boolean {
  const full = Math.max(1, draft.width - 2);
  let i = 0;
  for (const line of text.replace(/\r/g, "").split("\n").map(l => l.replace(/ +$/, ""))) {
    let rest = line;
    for (;;) {
      const row = draft.rows[i];
      if (row === undefined) return false;
      i++;
      if (rest === "") {
        if (row !== "") return false;
        break;
      }
      if (row === "" || !rest.startsWith(row)) return false;
      rest = rest.slice(row.length);
      if (rest === "") break;
      if (!/^[\x20-\x7e]*$/.test(row + rest)) return false;
      const gap = /^ */.exec(rest)![0].length;
      if (gap > 0) {
        const word = rest.slice(gap).split(" ")[0];
        if (word === "" || row.length + gap + word.length <= full - 1) return false;
        rest = rest.slice(gap);
      } else if (row.length !== full) {
        return false;
      }
    }
  }
  return i === draft.rows.length;
}

/**
 * #4948 (as M-3098 for Grok): the AgEnD lead markers agy shows as TAKEN above its live box — the first row of its
 * transcript echo (`> <marker>` at column 0; agy indents reply text two columns) or a queued message (`▸ <marker>...`).
 * A queued envelope shows only its first row, so its trailing message_id never reaches the screen; its marker does.
 * Empty when there is no readable box.
 */
export function readAgyTakenMarkers(pane: string): string[] {
  const found = locateAgyInputBox(pane);
  if (!found) return [];
  const markers: string[] = [];
  for (const row of found.rows.slice(0, found.top)) {
    const m = AGY_TAKEN_ROW.exec(row);
    if (m) markers.push(m[1]!);
  }
  return markers;
}
const AGY_TAKEN_ROW = /^(?:> |▸ )(\[(?:agend-(?:delivery|human)-id|hid):[^\]\s]+\])(?:\.\.\.)?(?: |$)/;

/**
 * agy's trust prompt, bottom-anchored (captured live, 1.3.1):
 *
 *   Do you trust the contents of this project?
 *   Antigravity CLI requires permission to read, edit, and execute files here.
 *   > Yes, I trust this folder
 *     No, exit
 *     ↑/↓ Navigate · enter Confirm
 *                                                   Gemini 3.8 Flash · high
 *
 * The row under the hint is agy's status: the model, right-aligned ("Gemini 3.8 Flash · high", or "GPT-OSS 120B
 * (Medium)" for a model without effort levels), or — under AgEnD's own statusLine hook, which every launch enables —
 * what that hook prints, "Context 0% used", at column 0 (#1825, captured from 1.3.4 and 1.3.5).
 *
 * "yes": the prompt is the live screen and the one cursor is on "Yes, I trust this folder"; "other": it is the live
 * screen but the cursor is elsewhere, missing or doubled; null: not the live screen (not present, or something other
 * than its own hint/status rows follows the options — a quoted copy in a conversation).
 */
export function agyTrustDialogState(pane: string): "yes" | "other" | null {
  const rows = pane.replace(/\r/g, "").split("\n").map(row => row.replace(/\s+$/, "")).filter(row => row.trim() !== "");
  let title = -1;
  for (let i = rows.length - 1; i >= 0; i--) if (/^[ \t]*Do you trust the contents of this project\?$/.test(rows[i]!)) { title = i; break; }
  if (title < 0) return null;
  const below = rows.slice(title + 1);
  const yes = below.findIndex(row => /^[ \t]*(?:\S[ \t]+)?Yes, I trust this folder$/.test(row));
  if (yes < 0 || yes > 2 || !/^[ \t]*(?:\S[ \t]+)?No, exit$/.test(below[yes + 1] ?? "")) return null;
  const tail = below.slice(yes + 2);
  // The key hint, then at most the status row — which, when it is the right-aligned model or AgEnD's hook text, is the
  // pane's last row (#1825 review: a row like that anywhere else is not agy's status).
  const hint = (row: string) => /Navigate|Confirm|·/.test(row);
  const status = (row: string) => hint(row) || /^[ \t]{20,}\S/.test(row) || /^[ \t]*Context \d+% used$/.test(row);
  if (tail.length > 2 || !tail.every((row, i) => (i === tail.length - 1 ? status(row) : hint(row)))) return null;
  const cursorOn = (row: string) => /^[ \t]*[>❯›][ \t]/.test(row);
  return cursorOn(below[yes]!) && !cursorOn(below[yes + 1]!) ? "yes" : "other";
}

/**
 * M-5656: remote card for agy's folder-trust prompt ("Do you trust the contents of this project?").
 * Requires exactly one cursor on either "Yes, I trust this folder" or "No, exit", outside any open code fence, and
 * binds the full prompt plus workspace path (when shown, never truncated) into the SHA-256 identity.
 */
export function agyTrustCard(pane: string): RemoteQuestionCard | null {
  if (pane.length > SELECTION_REQUEST_MAX) return null;
  const text = pane.replace(AGY_ANSI, "").replace(/\r/g, "");
  if (AGY_CTRL_CHARS.test(text) || agyTrustDialogState(text) === null) return null;
  const rawRows = text.split("\n").map(row => row.replace(/\s+$/, ""));
  let rawTitle = -1;
  for (let i = rawRows.length - 1; i >= 0; i--) if (/^[ \t]*Do you trust the contents of this project\?$/.test(rawRows[i]!)) { rawTitle = i; break; }
  if (rawTitle < 0 || agyInOpenFence(rawRows, rawTitle)) return null;
  const rows = rawRows.filter(row => row.trim() !== "");
  let title = -1;
  for (let i = rows.length - 1; i >= 0; i--) if (/^[ \t]*Do you trust the contents of this project\?$/.test(rows[i]!)) { title = i; break; }
  if (title < 0) return null;
  const below = rows.slice(title + 1);
  const yes = below.findIndex(row => /^[ \t]*(?:\S[ \t]+)?Yes, I trust this folder$/.test(row));
  if (yes < 0 || yes > 2 || !/^[ \t]*(?:\S[ \t]+)?No, exit$/.test(below[yes + 1] ?? "")) return null;
  const cursorOn = (row: string) => /^[ \t]*[>❯›][ \t]/.test(row);
  const yesCursor = cursorOn(below[yes]!);
  const noCursor = cursorOn(below[yes + 1]!);
  if (yesCursor === noCursor) return null; // Missing or doubled cursor: fail closed.
  const questionRows: string[] = [];
  if (title >= 2 && rows[title - 2]!.trim() === "Accessing workspace:") {
    const workspacePath = rows[title - 1]!.trim();
    if (!workspacePath || workspacePath.includes("…")) return null;
    questionRows.push(`Accessing workspace: ${workspacePath}`);
  }
  for (const r of rows.slice(title, title + 1 + yes)) questionRows.push(r.trim());
  const options: RemoteCardOption[] = [
    { n: 1, title: "Yes, I trust this folder", recommended: false, description: null },
    { n: 2, title: "No, exit", recommended: false, description: null },
  ];
  const identity = `agy-trust:${createHash("sha256").update(JSON.stringify(["agy-trust", ...questionRows, options.map(o => o.title)])).digest("hex")}`;
  return {
    kind: "question", identity, title: "Antigravity", question: questionRows.join("\n"), page: "options",
    options, freeText: false, cursor: yesCursor ? 0 : 1, typed: null, rowWidth: 0, noSkip: true, webOnly: true, humanOnly: true,
  };
}

/**
 * The levels on the `--effort` row of `agy --help`, in AgEnD's canonical order, or null when the row or its
 * `(a|b|…)` list is absent. 1.3.1: "--effort   Reasoning effort for the current CLI session (low|medium|high|xhigh|max)";
 * 1.0.10 has no --effort at all. Unknown names are dropped.
 */
export function parseAgyEffortLevels(help: string): string[] | null {
  const row = help.split("\n").find(line => /^\s*--effort\b/.test(line));
  const list = row ? /\(([A-Za-z]+(?:\|[A-Za-z]+)+)\)/.exec(row) : null;
  if (!list) return null;
  const offered = new Set(list[1].toLowerCase().split("|"));
  const levels = CANONICAL_EFFORT.filter(level => offered.has(level));
  return levels.length > 0 ? levels : null;
}

export function parseAntigravityModelsOutput(output: string): import("./types.js").ModelOption[] {
  const models: import("./types.js").ModelOption[] = [];
  const seen = new Set<string>();
  const validSlug = /^[A-Za-z0-9][A-Za-z0-9._:/+-]*$/;
  const validLabel = /^[A-Za-z0-9][A-Za-z0-9 ._:/()+-]*$/;

  for (const rawLine of output.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || /^(?:Fetching available models|Available models|Default model):?/i.test(line)) continue;

    const tab = line.indexOf("\t");
    const id = (tab >= 0 ? line.slice(0, tab) : line)
      .trim().replace(/^(?:[*•-]|\d+\.)\s*/, "").trim();
    const label = tab >= 0 ? line.slice(tab + 1).trim() : id;
    if (!id
      || !(tab >= 0 ? validSlug.test(id) : validLabel.test(id))
      || !validLabel.test(label)
      || seen.has(id)) continue;
    seen.add(id);
    models.push({ id, label });
  }
  return models;
}

export class AntigravityBackend implements CliBackend {
  readonly binaryName = "agy";
  private binaryPath: string;
  private readonly mcpWrapperPath: string;
  /** M-4232: the connector's launch token, 0600; agy's environment only names this file. */
  private readonly launchTokenPath: string;
  /** Recorded by writeConfig, handed to the operator after the launch is built (consumeLaunchWarning). */
  private pendingLaunchWarning: string | null = null;
  /** #5669: launch ID stamped into AGEND_AGY_LAUNCH_ID so stale statusline JSON from an earlier run is ignored. */
  private currentLaunchId: string | null = null;

  constructor(
    private instanceDir: string,
    private userHome = homedir(),
    private agendHome = getAgendHome(),
  ) {
    this.binaryPath = resolveBinary("agy");
    this.mcpWrapperPath = join(instanceDir, "agy-mcp-env.sh");
    this.launchTokenPath = join(instanceDir, "agy-launch-token");
  }

  /** #1811: what the last launch left out and why — the Log tab and daemon.log, never a channel. */
  private quietLaunchNotes: string[] = [];
  /** M-5372: this launch's note about agy's renewed login (preparePerAgentHome), until buildCommand hands it on. */
  private loginNote: string | null = null;
  consumeQuietLaunchNotes(): string[] { const notes = this.quietLaunchNotes; this.quietLaunchNotes = []; return notes; }

  consumeLaunchWarning(): string | null {
    const warning = this.pendingLaunchWarning;
    this.pendingLaunchWarning = null;
    return warning;
  }

  /**
   * Resolve the account folder (credential source of truth) and whether this
   * instance uses its own per-agent `<instanceDir>/agy-home` (#5669).
   *
   * Keyring-only safety: if the agent has not adopted `agy-home` yet and its
   * account folder has no real `antigravity-oauth-token` file, keep the legacy
   * launch so keyring-only default sign-ins never start signed out.
   */
  private resolveLaunchContext(config: CliBackendConfig): {
    profile: string | null;
    accountFolder: string;
    perAgent: boolean;
    agyHome: string;
  } {
    const profile = resolveCredentialProfile(config.backendOptions);
    const accountFolder = profile
      ? credentialProfileHome(this.agendHome, "antigravity", profile)
      : (this.userHome === homedir() && process.env.GEMINI_HOME?.trim()
          ? resolve(process.env.GEMINI_HOME.trim(), "antigravity-cli")
          : join(this.userHome, ".gemini", "antigravity-cli"));
    if (profile) {
      prepareCredentialProfileHome(credentialHomeSpec("antigravity")!, accountFolder);
    }
    const perAgent = shouldUsePerAgentAntigravityHome(this.instanceDir, accountFolder);
    if (perAgent) {
      const agyHome = ensureAntigravityAgentHome(this.instanceDir);
      return { profile, accountFolder, perAgent: true, agyHome };
    }
    if (profile) {
      seedFirstRun(accountFolder, config.workingDirectory, join(this.agendHome, "agy-statusline.sh"));
    }
    return { profile, accountFolder, perAgent: false, agyHome: accountFolder };
  }

  private preparePerAgentHome(config: CliBackendConfig, ctx: { profile: string | null; accountFolder: string; agyHome: string }): void {
    migrateLegacyAntigravityConversation({
      instanceDir: this.instanceDir,
      agyHome: ctx.agyHome,
      sourceAccountFolder: ctx.accountFolder,
      sourceProfile: ctx.profile,
      workingDirectory: config.workingDirectory,
      peerWorkingDirectories: config.peerWorkingDirectories,
    });
    const link = linkAntigravityAuthFile(ctx.agyHome, ctx.accountFolder);
    // M-5372: agy's own renewal of the same account's login is routine: the Log tab and daemon.log only. Another account,
    // or one AgEnD can't confirm, is told to the person, beside any warning this launch already carries: the link is
    // restored now, so no later launch would say it.
    const said = replacedLoginText(link.replaced, config.displayName || config.instanceName);
    if (said?.tell) this.pendingLaunchWarning = this.pendingLaunchWarning ? `${this.pendingLaunchWarning}\n${said.text}` : said.text;
    else if (said) this.loginNote = said.text;
    // M-5051: an agent the pre-#5722 scan may have moved into an older conversation gets one notice with the way back.
    // Marked shown only once it takes the slot, so a launch that already carries another warning does not lose it.
    if (!this.pendingLaunchWarning) {
      const recorded = agyMigrationMismatch({ agyHome: ctx.agyHome, sourceAccountFolder: ctx.accountFolder, sourceProfile: ctx.profile, workingDirectory: config.workingDirectory, peerWorkingDirectories: config.peerWorkingDirectories });
      if (recorded) {
        this.pendingLaunchWarning = t("agy.migration_mismatch", config.displayName || config.instanceName, recorded, config.instanceName);
        markAgyMigrationMismatchNoticeShown(ctx.agyHome);
      }
    }
  }

  /**
   * AGEND-119 / #5669: environment + `--app_data_dir` args for this launch.
   * For per-agent homes, always points `--app_data_dir` at `<instanceDir>/agy-home`
   * with the `pin` and per-launch ID. For legacy fallback (no token file yet),
   * matches the prior behavior (named profile folder + pin, or bare default).
   */
  private profileLaunch(
    config: CliBackendConfig,
    ctx: { profile: string | null; accountFolder: string; perAgent: boolean; agyHome: string },
    launchId: string | null,
  ): { env: string; args: string } | null {
    if (ctx.perAgent) {
      const launch = credentialProfileLaunchAt("antigravity", ctx.agyHome);
      if (!launch) return null;
      const envEntries: Array<[string, string]> = Object.entries(launch.env);
      if (launchId) envEntries.push([AGY_LAUNCH_ID_ENV, launchId]);
      return {
        env: envEntries.map(([name, value]) => `${name}=${shellQuote(value)} `).join(""),
        args: launch.args.map(arg => ` ${shellQuote(arg)}`).join(""),
      };
    }
    if (!ctx.profile) return null;
    const launch = credentialProfileLaunch(this.agendHome, "antigravity", ctx.profile);
    if (!launch) return null;
    return { env: Object.entries(launch.env).map(([name, value]) => `${name}=${shellQuote(value)} `).join(""), args: launch.args.map(arg => ` ${shellQuote(arg)}`).join("") };
  }

  private launchConversation: "own" | "folder" | "fresh" = "fresh";
  launchedConversation(): "own" | "folder" | "fresh" { return this.launchConversation; }

  private readonly launchVersion = new LaunchVersion();
  async prepareLaunch(): Promise<void> {
    await this.launchVersion.prepare("antigravity", this.binaryPath);
  }

  busyQueueSession(): string | null {
    if (!this.currentLaunchId || !busyQueueReleases("antigravity")?.includes(this.launchVersion.current(this.binaryPath) ?? "")) return null;
    return readRecordedAgyConversationId(this.instanceDir, this.currentLaunchId, true);
  }

  busyQueueFits(wire: string): boolean {
    // Avoid pasting a collapsed preview whose contents cannot be checked.
    return wire.length <= 512 && wire.split("\n").length <= 4;
  }

  busyQueueDraft(pane: string, wire: string): boolean {
    const draft = agyInputDraft(pane);
    return !!readAgyInputBox(pane) && !!draft && agyDraftShows(draft, wire);
  }

  buildCommand(config: CliBackendConfig): string {
    this.launchVersion.launch(this.binaryPath);
    // agy 1.1.17+ has no per-workspace MCP config and no --mcp-config flag. Its
    // global MCP child does inherit the CLI process environment, so MCP-mode
    // instances launch through an owner-only wrapper written by writeConfig().
    // The wrapper keeps socket paths and decisions out of the shared config.
    const prefix = config.agentMode === "mcp" && existsSync(this.mcpWrapperPath)
      ? `${shellQuote(this.mcpWrapperPath)} `
      : "";
    const ctx = this.resolveLaunchContext(config);
    if (ctx.perAgent) {
      this.preparePerAgentHome(config, ctx);
    }
    if (config.skipResume) {
      clearAgyStatusLineData(this.instanceDir);
    }
    const launchId = ctx.perAgent ? randomUUID() : null;
    this.currentLaunchId = launchId;
    // Variables come before the wrapper (which is `exec "$@"`, so it takes a command, not an assignment) and `--app_data_dir` right after the binary.
    const profile = this.profileLaunch(config, ctx, launchId);
    let cmd = `${profile?.env ?? ""}${prefix}${this.binaryPath}${profile?.args ?? ""}`;
    // agy 1.5.7+ can default to Auto. Override only this session, including resumed conversations.
    if (config.skipPermissions !== false) cmd += " --dangerously-skip-permissions";
    else cmd += ` --settings ${shellQuote(JSON.stringify({ agentMode: "", toolPermission: "strict" }))}`;
    this.launchConversation = "fresh";
    if (!config.skipResume) {
      if (ctx.perAgent) {
        const pinned = config.resumeSessionId?.trim() || readRecordedAgyConversationId(this.instanceDir);
        if (pinned && agyConversationDbExists(ctx.agyHome, pinned)) {
          cmd += ` --conversation ${shellQuote(pinned)}`;
          this.launchConversation = "own";
        }
      } else {
        cmd += " --continue";
        this.launchConversation = "folder";
      }
    }
    if (config.model) warnIfModelMismatch("antigravity", config.model);
    // #1811: the configured effort, where this agy takes it (1.0.x has no --effort; launch-effort.ts); else a quiet note.
    const effort = flagEffort("antigravity", config.effort, this.binaryPath);
    // #1825: with an effort, the model is the catalog's variant for that level; never `--model` + another `--effort`.
    const env = effort.level ? readAgyCliEnv(this.agendHome, this.binaryPath) : null;
    const launch = resolveAgyLaunch(config.model || undefined, effort.level ?? null, env?.models ?? null, env?.currentModel ?? null);
    // agy may expose human-readable model names containing spaces/parens.
    if (launch.model) cmd += ` --model ${shellQuote(launch.model)}`;
    if (launch.effort) cmd += ` --effort ${launch.effort}`;
    this.quietLaunchNotes = [this.loginNote, effort.note, launch.note].filter((note): note is string => !!note);
    this.loginNote = null;
    return cmd;
  }

  /** agy >= 1.1.0 accepts hidden working directories (upstream issue #20). */
  resolveWorkingDirectory(workingDirectory: string, instanceName?: string): string {
    void instanceName;
    mkdirSync(workingDirectory, { recursive: true });
    return workingDirectory;
  }

  writeConfig(config: CliBackendConfig): void {
    // Write .agents/AGENTS.md in the persistent configured workspace (board 0340ec89: the name agy reads).
    const cwd = this.resolveWorkingDirectory(config.workingDirectory, config.instanceName);
    this.pendingLaunchWarning = null;
    this.loginNote = null;
    const agentsDir = join(cwd, ".agents");
    mkdirSync(agentsDir, { recursive: true });
    migrateAgyAgentsFile(cwd);
    // This instance's block in a legacy file that stays (a person's own file beside the new one) moves out of it.
    const legacy = agyLegacyAgentsFile(cwd);
    if (legacy) { try { if (removeMarker(legacy, config.instanceName)) rmSync(legacy, { force: true }); } catch { /* best effort */ } }

    if (config.instructions) {
      const target = join(cwd, AGY_AGENTS_FILE);
      // A person's symlink there is theirs: a live one is written through (its file is what agy reads), a dangling one is
      // kept and not followed — nothing is created where it points — and the launch says so.
      if (danglingSymlink(target)) this.pendingLaunchWarning = t("agy.instructions_link_dangling", target);
      else {
        appendWithMarker(target, config.instanceName, config.instructions);
        this.warnIfInstructionsOverBudgetOrShared(target, config.instanceName);
      }
    }

    if (config.agentMode === "mcp" && Object.keys(config.mcpServers).length > 0) {
      this.writeMcpEnvWrapper(config);
      this.ensureGlobalMcpLauncher(config);
    } else {
      // An instance explicitly switched to CLI mode must not retain secrets from
      // an earlier MCP-mode launch.
      try { unlinkSync(this.mcpWrapperPath); } catch { /* absent */ }
      writeLaunchTokenFile(this.launchTokenPath, undefined);
    }

    if (config.skipResume) {
      clearAgyStatusLineData(this.instanceDir);
    }
    const ctx = this.resolveLaunchContext(config);
    if (ctx.perAgent) {
      this.preparePerAgentHome(config, ctx);
      const statusLineScript = writeAgyStatusLineScript(this.instanceDir);
      seedFirstRun(ctx.agyHome, config.workingDirectory, statusLineScript);
      this.enableStatusLine(ctx.agyHome, statusLineScript);
    } else {
      this.enableStatusLine(ctx.agyHome);
    }
  }

  /**
   * M-4841: agy 1.6.1 silently truncates each rule file past 24,000 bytes on line boundaries.
   * Warn when `.agents/AGENTS.md` exceeds that cap or when multiple AgEnD instances append blocks
   * into the same workspace file (which typically exceeds 24,000 bytes together).
   */
  private warnIfInstructionsOverBudgetOrShared(target: string, instanceName: string): void {
    try {
      const content = readFileSync(target, "utf-8");
      const size = Buffer.byteLength(content, "utf-8");
      const others = listMarkerIds(content).filter(id => id !== instanceName);
      const over = size > AGY_RULE_FILE_MAX_BYTES;
      if (!over && others.length === 0) return;
      const sizeFmt = size.toLocaleString("en-US");
      const limitFmt = AGY_RULE_FILE_MAX_BYTES.toLocaleString("en-US");
      if (over && others.length > 0) {
        console.warn(`[agend] ${target} is ${size} bytes (exceeds agy's ${AGY_RULE_FILE_MAX_BYTES}-byte per-file limit) and shared with other AgEnD instance(s): ${others.join(", ")} — tail instructions will be truncated`);
        this.pendingLaunchWarning = t("agy.instructions_truncated_shared", target, sizeFmt, limitFmt, others.join(", "));
      } else if (over) {
        console.warn(`[agend] ${target} is ${size} bytes, exceeds agy's ${AGY_RULE_FILE_MAX_BYTES}-byte per-file limit — tail instructions will be truncated`);
        this.pendingLaunchWarning = t("agy.instructions_truncated", target, sizeFmt, limitFmt);
      } else {
        console.warn(`[agend] ${target} contains AgEnD instruction blocks for multiple instances (${[instanceName, ...others].join(", ")}) — combined size (${size} bytes) risks exceeding agy's ${AGY_RULE_FILE_MAX_BYTES}-byte per-file limit`);
        this.pendingLaunchWarning = t("agy.instructions_shared", target, others.join(", "), sizeFmt, limitFmt);
      }
    } catch { /* best effort — never block launch */ }
  }

  /**
   * The named account's folder, prepared: a real folder (no link), and — only for the files it does not have yet — the first-run files GENERATED for this instance (antigravity-first-run.ts: nothing is
   * read from the default account's folder, nothing is copied). The trust written is this instance's own working directory.
   */
  private preparedAccountFolder(config: CliBackendConfig, profile: string): string {
    const folder = credentialProfileHome(this.agendHome, "antigravity", profile);
    prepareCredentialProfileHome(credentialHomeSpec("antigravity")!, folder);
    seedFirstRun(folder, config.workingDirectory, join(this.agendHome, "agy-statusline.sh"));
    return folder;
  }

  /**
   * The folder agy keeps this instance's settings in: its named account's own, or the default sign-in's. A named account's is prepared first (a real folder, no link, seeded from the default's first run): the
   * settings are written into it, and a folder that is a link to another account's must be refused before anything is written through it.
   */
  private accountFolder(config: CliBackendConfig): string {
    const profile = resolveCredentialProfile(config.backendOptions);
    if (!profile) return join(this.userHome, ".gemini", "antigravity-cli");
    return this.preparedAccountFolder(config, profile);
  }

  private writeMcpEnvWrapper(config: CliBackendConfig): void {
    const entry = Object.values(config.mcpServers)[0];
    if (!entry) return;
    ensureInstanceDir(this.instanceDir);
    // M-4232: agy hands this environment to every child (the person's MCP servers, shell commands), so the launch
    // token stays out of it: a 0600 file in the instance directory holds it and the connector reads it from there.
    const { [LAUNCH_TOKEN_ENV]: token, ...env } = entry.env ?? {};
    writeLaunchTokenFile(this.launchTokenPath, token);
    const exports = Object.entries({ ...env, AGEND_INSTANCE_NAME: config.instanceName, ...(token ? { [LAUNCH_TOKEN_FILE_ENV]: this.launchTokenPath } : {}) })
      .map(([key, value]) => `export ${key}=${shellQuote(String(value))}`)
      .join("\n");
    writeFileSync(
      this.mcpWrapperPath,
      `#!/bin/sh\n${exports}\nexec "$@"\n`,
      { mode: 0o700 },
    );
    // mode only applies on create; also heal a wrapper from an older version.
    chmodSync(this.mcpWrapperPath, 0o700);
  }

  private ensureGlobalMcpLauncher(config: CliBackendConfig): void {
    const entry = Object.values(config.mcpServers)[0];
    const serverPath = entry?.args?.[0];
    if (!entry || typeof serverPath !== "string") return;

    const configDir = join(this.userHome, ".gemini", "config");
    const configPath = join(configDir, "mcp_config.json");
    const lockPath = join(configDir, ".agend-mcp.lock");
    mkdirSync(configDir, { recursive: true });

    let lockFd: number | undefined;
    try {
      try {
        lockFd = openSync(lockPath, "wx", 0o600);
      } catch (err) {
        // A crashed writer must not block every future agy launch forever.
        try {
          if (Date.now() - statSync(lockPath).mtimeMs > 30_000) unlinkSync(lockPath);
          else return; // another fleet process is writing the identical entry
          lockFd = openSync(lockPath, "wx", 0o600);
        } catch {
          return;
        }
      }
      writeFileSync(lockFd, String(process.pid));

      let root: Record<string, unknown> = {};
      if (existsSync(configPath)) {
        try {
          const content = readFileSync(configPath, "utf-8").trim();
          root = content ? JSON.parse(content) : {};
        } catch {
          throw new Error(`Refusing to overwrite invalid Antigravity MCP config: ${configPath}`);
        }
      }
      if (!root || typeof root !== "object" || Array.isArray(root)) {
        throw new Error(`Refusing to overwrite invalid Antigravity MCP config: ${configPath}`);
      }

      const existing = root.mcpServers;
      const servers: Record<string, unknown> = existing && typeof existing === "object" && !Array.isArray(existing)
        ? { ...(existing as Record<string, unknown>) }
        : {};

      // Remove only entries recognizable as older AgEnD-managed servers. Key
      // names alone are not ownership evidence: a user may have their own
      // server named "agend".
      for (const [name, value] of Object.entries(servers)) {
        if (name === "agend-fleet") continue;
        if (this.isManagedAgendMcpEntry(value)) delete servers[name];
      }

      const current = servers["agend-fleet"];
      if (current && !this.isManagedAgendMcpEntry(current)) {
        throw new Error("Antigravity MCP server name 'agend-fleet' is already user-managed");
      }
      servers["agend-fleet"] = {
        command: entry.command,
        args: [join(dirname(serverPath), "agy-mcp-launcher.js")],
        tools: agyEagerToolsConfig(),
      };
      root.mcpServers = servers;

      const tempPath = `${configPath}.${process.pid}.tmp`;
      writeFileSync(tempPath, JSON.stringify(root, null, 2) + "\n", { mode: 0o600 });
      chmodSync(tempPath, 0o600);
      renameSync(tempPath, configPath);
      chmodSync(configPath, 0o600);
    } finally {
      if (lockFd !== undefined) {
        closeSync(lockFd);
        try { unlinkSync(lockPath); } catch { /* stale cleanup */ }
      }
    }
  }

  private isManagedAgendMcpEntry(value: unknown): boolean {
    if (!value || typeof value !== "object" || Array.isArray(value)) return false;
    const entry = value as Record<string, unknown>;
    const env = entry.env;
    if (env && typeof env === "object" && !Array.isArray(env)
      && typeof (env as Record<string, unknown>).AGEND_SOCKET_PATH === "string") return true;
    const command = typeof entry.command === "string" ? entry.command : "";
    const args = Array.isArray(entry.args) ? entry.args.filter((arg): arg is string => typeof arg === "string") : [];
    return [command, ...args].some(path => /(?:^|[/\\])(?:mcp-server|agy-mcp-launcher)\.js$/.test(path));
  }

  /**
   * Make agy's TUI footer show context usage so /ctx can scrape it. agy has no
   * native context-% element — its statusLine is a hook that runs a command
   * script and renders whatever the script prints. So we (1) write a small
   * script that turns agy's JSON telemetry into "Context N% used", and (2) point
   * statusLine.command at it (+ enabled: true) in the user's global
   * ~/.gemini/antigravity-cli/settings.json. A user's OWN statusLine.command is
   * never overwritten. Best-effort — never blocks launch.
   */
  private enableStatusLine(agyDir?: string, perInstanceScriptPath?: string): void {
    try {
      const globalScriptPath = join(this.agendHome, "agy-statusline.sh");
      let scriptPath: string;
      if (perInstanceScriptPath) {
        scriptPath = perInstanceScriptPath;
      } else {
        // (Re)write our legacy global statusline script. agy pipes JSON telemetry on stdin;
        // we emit "Context N% used" (matches parseContextPercent). Uses AgEnD's own Node
        // (process.execPath, #1450 C5) rather than jq or a `node` from PATH.
        scriptPath = globalScriptPath;
        const js = "let d='';process.stdin.on('data',c=>d+=c);process.stdin.on('end',()=>{try{const j=JSON.parse(d);console.log('Context '+(Math.round(j.context_window?.used_percentage||0))+'% used')}catch{}})";
        const script = `#!/bin/bash
# AgEnD-generated agy statusline — prints "Context N% used" for /ctx to scrape.
exec ${shellQuote(process.execPath)} -e ${shellQuote(js)}
`;
        try {
          ensureAgendHome(this.agendHome);
          writeFileSync(scriptPath, script, { mode: 0o755 });
          chmodSync(scriptPath, 0o755);  // writeFileSync mode only applies on create
        } catch { /* best effort — a bad script write shouldn't block settings */ }
      }
      if (!agyDir) return;

      const settingsPath = join(agyDir, "settings.json");
      let settings: Record<string, unknown> = {};
      try { settings = JSON.parse(readFileSync(settingsPath, "utf-8")) ?? {}; } catch { /* new/empty/corrupt → start fresh */ }
      if (typeof settings !== "object" || settings === null || Array.isArray(settings)) settings = {};
      const statusLine = (settings.statusLine && typeof settings.statusLine === "object" && !Array.isArray(settings.statusLine))
        ? settings.statusLine as Record<string, unknown>
        : {};

      let changed = false;
      if (statusLine.enabled !== true) { statusLine.enabled = true; changed = true; }
      // Only install our script if the user hasn't set their own command (upgrade from
      // AgEnD's own global script to the per-instance script is allowed).
      const existingCmd = typeof statusLine.command === "string" ? statusLine.command.trim() : "";
      const hasUserCommand = existingCmd !== "" && existingCmd !== globalScriptPath && existingCmd !== scriptPath;
      if (!hasUserCommand && statusLine.command !== scriptPath) { statusLine.command = scriptPath; changed = true; }

      if (!changed) return;  // nothing to update — don't rewrite the user's file
      settings.statusLine = statusLine;
      mkdirSync(agyDir, { recursive: true });
      writeFileSync(settingsPath, JSON.stringify(settings, null, 2) + "\n");
    } catch { /* best effort — never block launch on statusline config */ }
  }

  cleanup(config: CliBackendConfig): void {
    // This instance's block, from the file agy reads and from a legacy one that is still a file of its own.
    for (const agentsPath of [join(config.workingDirectory, AGY_AGENTS_FILE), agyLegacyAgentsFile(config.workingDirectory)]) {
      if (!agentsPath) continue;
      try {
        if (removeMarker(agentsPath, config.instanceName)) rmSync(agentsPath, { force: true });
      } catch { /* best effort */ }
    }
    try { unlinkSync(this.mcpWrapperPath); } catch { /* absent */ }
    try { writeLaunchTokenFile(this.launchTokenPath, undefined); } catch { /* best effort */ }
  }

  signInScreenActive(pane: string): boolean {
    return agyLoginScreenActive(pane);
  }

  getReadyPattern(): RegExp {
    // Earlier prompts observed in the TUI are either a pie context reading
    // ("◑ 42%") on its own footer line, or a standalone ">" between separators.
    // The newer empty Auto-mode box has its own bounded alternative below.
    // Pie branch is line-anchored so agent prose like "● 45% 完成" cannot
    // false-ready the pane (● is in PIE_CLASS).
    //
    // Bare `Gemini` was removed: it is the model label in the persistent header,
    // on screen while streaming too, so it made the whole pattern constant-true
    // (same failure as claude-code's old `ok` — see #415). The remaining markers
    // are still visible during generation; getBusyPattern() is what separates
    // idle from working.
    return new RegExp(`\\? for shortcuts|^\\s*${PIE_CLASS}\\s*\\d+%|^>\\s*$|${AGY_AUTO_MODE_COMPOSER.source}`, "m");
  }

  /**
   * The live spinner line, on screen only while agy is generating — as reported
   * from the duplicate-reply incident pane: a rotating star/dot glyph, a
   * "thinking" verb, and a live seconds timer, e.g. `✢ Thinking… 12s` /
   * `· Reasoning... (esc to cancel)`.
   *
   * The first alternative was reconstructed from that incident report, never captured.
   *
   * #1328, captured live from a signed-in agy 1.3.1 (tests/fixtures/agy-1.3.1-busy-generating*.pane.txt): the
   * working row is a BRAILLE spinner frame, a verb and an ellipsis, and nothing else — `⣯  Generating...` — with no
   * timer and no `(esc to cancel)` on it, so the first alternative never matched and agy was always seen as idle.
   * Under AgEnD's own statusLine the footer is blank while working (no `esc to cancel` hint either), so this row is
   * the one signal. It is gone once the reply is written.
   *
   * Only the CLI's own row counts, by where it is: in all 84 captured working frames it starts at column 0 (agy
   * indents the reply two columns, `  40`) and is the last row above the live composer box — separator, input
   * row(s), separator, at most a footer, then the end of the pane. The same text quoted in a reply (indented), in
   * the scrollback, or anywhere but right above the composer does not count, so a finished turn that talks about the
   * spinner is still idle.
   */
  getBusyPattern(): RegExp {
    return new RegExp(`${AGY_LEGACY_BUSY_ROW.source}|${AGY_WORKING_ROW_ABOVE_COMPOSER.source}`, "mu");
  }

  // agy periodically reruns and repaints its statusLine hook even when the
  // resulting footer is byte-for-byte identical on screen. A raw tmux %output
  // event is therefore not sufficient evidence that the agent started work.
  hasPeriodicPaneRedraw(): boolean { return true; }

  /**
   * #4948: the live input box, read structurally (readAgyInputBox). As for Claude Code and Grok, a delivery's unique id
   * is a human-receipt proof only while this reader can see the box; a screen it cannot read proves nothing.
   */
  readInputRow(pane: string): InputBox | null {
    return readAgyInputBox(pane);
  }

  /** #4948: the lead markers agy shows as taken (echoed, or held in its queue) above the live box. */
  readTakenMarkers(pane: string): string[] {
    return readAgyTakenMarkers(pane);
  }

  /**
   * M-4946: idle delivery requires agy's real composer box at the bottom of the screen (fail closed on the quota-limit
   * menu or any future unrecognized overlay painted below the composer).
   */
  idleComposerReady(pane: string): boolean {
    return locateAgyInputBox(pane) !== null;
  }

  /** M-4946: live composer draft so Daemon.clearRestoredInputDraft never pastes onto or submits unknown text. */
  inputDraft(pane: string): InputDraft | null {
    return agyInputDraft(pane);
  }

  inputDraftShows(draft: InputDraft, text: string): boolean {
    return agyDraftShows(draft, text);
  }

  /** Readline/Bubble Tea clear sequence for clearing a provably AgEnD-owned restored draft (verified on agy 1.6.1). */
  getClearInputKeys(): readonly string[] { return ["C-u", "C-k", "BSpace", "DC"]; }

  getContextUsage(): number | null {
    return null;
  }

  getSessionId(): string | null {
    return readRecordedAgyConversationId(this.instanceDir, this.currentLaunchId ?? undefined);
  }

  // agy does not implement /quit — it treats it as a normal chat message.
  // Verified with agy 1.1.8: two Ctrl+C presses exit the idle TUI cleanly.
  getQuitCommand(): null { return null; }
  getQuitKey(): string { return "C-c"; }
  getQuitKeyPresses(): number { return 2; }

  // agy's own summarizing /compact (board 0340ec89). A compact goes through topic-commands'
  // compactCommandForBackend, which also refuses an agy older than 1.3.5 instead of clearing it.
  getCompactCommand(): string { return "/compact"; }
  getClearCommand(): string { return "/clear"; }

  // agy's documented interrupt is Ctrl+C (2-stage: 2nd press exits the CLI).
  // Escape also stops streams and can't exit the app, so it's the safer cancel.
  getCancelKey(): string { return "Escape"; }

  // The levels come from the binary's own `--help` ("--effort … (low|medium|high|xhigh|max)" in 1.3.1), read by the
  // CLI env probe (probeCLIEnv, in its bounded worker) and cached with the rest of the CLI env; until a probe has run,
  // or when the help lists none, low|medium|high, so xhigh/max then clamp to high, which the caller reports.
  getEffortStrategy(): "runtime" | "restart" | "unsupported" { return EFFORT_CAPABILITIES["antigravity"].strategy; }
  getEffortLevels(): string[] { return agyEffortLevels(); }

  // Fleet first attempts the version-gated verified inline path (M-3180); restart remains the conservative fallback.
  getModelSwitchStrategy(): "runtime" | "restart" { return "restart"; }

  /**
   * `agy models`. For a NAMED account (`config.credentialStoreHome`: its folder) the same command is run the way the account's
   * agent is launched — the pin as the environment, `--app_data_dir <folder>` right after the binary — so it answers as that
   * account (measured on 1.5.9: an empty folder answers "Please sign in", the default sign-in answers its list). Fail closed:
   * a folder without a sign-in, or a launch that cannot be built, gives none — never the default account's list under the
   * account's name (#3526 / D7). The default account (no folder) runs exactly as before.
   */
  async listModels(config?: CliBackendConfig): Promise<import("./types.js").ModelOption[]> {
    // agy 1.1.24 emits `slug<TAB>Display Name`; older releases emitted one slug
    // or human-readable name per line. stderr carries the fetching spinner and
    // is intentionally ignored.
    try {
      const folder = config?.credentialStoreHome;
      let args = ["models"], env: NodeJS.ProcessEnv | undefined;
      if (folder) {
        const launch = credentialProfileLaunchAt("antigravity", folder);
        if (!launch || antigravityStoreHasLogin(folder) !== true) return [];
        args = [...launch.args, "models"];
        env = { ...process.env, ...launch.env };
      }
      const out = execFileSync(this.binaryPath, args,
        { encoding: "utf-8", timeout: 5000, stdio: ["ignore", "pipe", "ignore"], ...(env ? { env } : {}) });
      const models = parseAntigravityModelsOutput(out);
      if (models.length) return models;
    } catch { /* unknown format — fall back to free-text */ }
    return [];
  }

  async probeCLIEnv(config?: CliBackendConfig) {
    const { probeCliVersion } = await import("./types.js");
    // agy stores the selected model in its own settings.json (the same file the
    // statusline hook lives in), e.g. "model": "Gemini 3.5 Flash (Medium)".
    let currentModel: string | undefined;
    try {
      // A named account keeps its selected model in its own folder, not the default sign-in's.
      const s = JSON.parse(readFileSync(join(config?.credentialStoreHome ?? join(this.userHome, ".gemini", "antigravity-cli"), "settings.json"), "utf-8"));
      if (typeof s?.model === "string" && s.model.trim()) currentModel = s.model.trim();
    } catch { /* no settings / unreadable */ }
    const models = await this.listModels(config);
    if (currentModel) {
      // settings.json stores the display name, while `agy --model` and the
      // Settings picker use the TSV slug. Keep an already-slug value unchanged.
      currentModel = models.find(model => model.label === currentModel)?.id ?? currentModel;
    }
    // The effort levels this binary takes, from its own --help (#1328). Runs here, in the probe worker, never on a
    // tool path. A help that lists none gives [] (the fallback applies); one that could not be read leaves them out,
    // and the cache keeps the previous levels only for the same version (persistCliEnvProbeResult).
    let effortLevels: string[] | undefined;
    try {
      // agy prints its usage to stderr (#1825); readHelpText takes it from there.
      const help = readHelpText(this.binaryPath);
      effortLevels = parseAgyEffortLevels(help) ?? [];
    } catch { /* no help → previous value for the same version, else the fallback */ }
    // The file this probe ran: its catalog and levels describe that binary while it stays installed (#1825 review).
    const binary = cliBinaryIdentity(this.binaryPath) ?? undefined;
    return { version: probeCliVersion(this.binaryPath), models, currentModel, ...(effortLevels ? { effortLevels } : {}), ...(binary ? { binary } : {}) };
  }

  getErrorPatterns(): ErrorPattern[] {
    return [
      // The account-level cap, relayed verbatim from the server ("Individual
      // quota reached. Please upgrade your subscription to increase your
      // limits. Resets in 139h12m12s."). Listed before the RESOURCE_EXHAUSTED
      // backstop: the monitor fires the FIRST matching pattern, and this one's
      // full line carries the reset time the usage overlay parses. The backstop
      // is that error code only. The word "quota" in chat is not a quota error,
      // and this cap line must not be reported again on the next scan (#4506).
      // The quota summary API cannot see this cap — its buckets read 0% used
      // while the CLI is blocked — so this pane line is the only source of truth.
      // 1.5.32's second "quota reached" phrase is "third-party quota reached".
      {
        pattern: /(?:Individual|Organization|third-party) quota reached[^\n]*/i,
        type: "quota",
        action: "notify",
        message: "Antigravity quota reached",
        formatMessage: m => m[0].trim(),
        notice: (m) => {
          const resets = m ? /\bResets in ([0-9][0-9hms]*)/i.exec(m[0]) : null;
          return quotaLine("Antigravity", "quota", resets ? { reset: { in: resets[1]! } } : {});
        },
        skipRecoveryWait: true,
      },
      // M-4946: agy 1.6.1 per-plan/pool quota limit ("⚠ You've reached your [plan] quota limit.[ Resets <time>.]").
      // Anchored to the warning glyph so quoted prose never matches. Pauses ONLY this instance (reason: "quota" → Needs you
      // "AI account limit") and sets accountCap: false so other pools on the same profile (e.g. Gemini) stay visible in Usage.
      {
        pattern: /^ ?⚠ You've reached your (?:[^\n]{1,80}? )?quota limit\.[^\n]*/m,
        type: "quota",
        action: "pause",
        accountCap: false,
        message: "Antigravity quota limit reached",
        formatMessage: m => m[0].replace(/^ ?⚠\s*/, "").trim(),
        notice: (m) => quotaPausedLine("Antigravity", "quota", m ? agyQuotaLimitReset(m[0]) : undefined),
        skipRecoveryWait: true,
      },
      // M-5852: RESOURCE_EXHAUSTED can be a transient 429 or output mentioning the code with no reset time.
      // Notify this instance only (accountCap: false) so it never stamps a false 1-hour account cap over healthy usage.
      { pattern: /\bRESOURCE_EXHAUSTED\b/i, type: "quota", action: "notify", accountCap: false, message: "Quota exhausted", notice: () => quotaLine("Antigravity", "quota") },
      { pattern: /error.*authentication|UNAUTHENTICATED/i, type: "auth_error", action: "pause", message: "Antigravity authentication error — needs re-login" },
      // Model generation change pins the resumed session to a dead model placeholder
      // (e.g. MODEL_PLACEHOLDER_M264) → every message returns "unknown model key".
      // The CLI stays up, so this never self-recovers — force a fresh restart
      // (skipRecoveryWait) that abandons the session so agy falls back to a valid
      // model. skipRecoveryWait: the CLI is still at its prompt, not crashed.
      { pattern: /unknown model key|failed to construct executor/i, type: "model_error", action: "restart", message: "Model no longer available — restarting with a fresh session", skipRecoveryWait: true },
    ];
  }

  getStartupDialogs(): StartupDialog[] {
    return [
      ...agyOnboardingDialogs(),
      // #1328, captured live from agy 1.3.1 (tests/fixtures/agy-1.3.1-trust-dialog.pane.txt): the title is "Do you
      // trust the contents of this project?", then "> Yes, I trust this folder" / "  No, exit". Enter confirms the
      // row under the cursor, so it is sent once, and only when the cursor is verified on "Yes"; a prompt still up
      // after that, or one with the cursor anywhere else, is held for a human (the hold that follows).
      {
        pattern: /Yes, I trust this folder/,
        isActive: pane => agyTrustDialogState(pane) === "yes",
        keys: ["Enter"],
        description: "Trust folder prompt",
        blocksDelivery: true,
        inputBlocked: true,
        autoResolutionKey: "antigravity-folder-trust",
      },
      this.trustHoldDialog(),
      this.permissionHoldDialog(),
      this.modelResolveHoldDialog(),
      // M-4946: if a resumed pane already shows the quota-limit menu at startup, hold it so ready-check never passes.
      { ...this.quotaLimitDialog(), keys: [], holdOnly: true, verifyAfterKeys: false, answeredByAgend: false, dismissIncident: undefined },
    ];
  }

  /**
   * M-4946: agy 1.6.1's Quota limit reached menu (Rules 4 & 11). Default cursor sits on `Upgrade your plan` (paid).
   * Escape closes the menu without selecting any paid or model-switch option, then dismissIncident pauses only this
   * instance with reason "quota" (Needs you "AI account limit") without overwriting Usage's other pools on the profile.
   */
  private quotaLimitDialog(): RuntimeDialog {
    return {
      pattern: /Quota limit reached|Out of AI credits|Upgrade to keep going/,
      isActive: agyQuotaLimitDialogActive,
      keys: ["Escape"],
      description: "Antigravity quota limit menu — Escape closes it without selecting Upgrade or AI credits",
      blocksDelivery: true,
      inputBlocked: true,
      verifyAfterKeys: true,
      autoResolutionKey: "antigravity-quota-limit",
      answeredByAgend: true,
      dismissIncident: {
        type: "quota",
        action: "pause",
        accountCap: false,
        message: "Antigravity quota limit reached — paused",
        notice: pane => quotaPausedLine("Antigravity", "quota", agyQuotaLimitReset(pane)),
      },
    };
  }

  /** M-4782: agy 1.6.0's "Failed to resolve model selection" screen, at start-up and at runtime: never keyed by AgEnD. */
  private modelResolveHoldDialog(): RuntimeDialog {
    return {
      pattern: AGY_MODEL_RESOLVE_FOOTER,
      isActive: pane => agyModelResolvePrompt(pane) !== null,
      requestIdentity: pane => agyModelResolveCard(pane)?.identity ?? null,
      humanOnly: true,
      keys: [],
      holdOnly: true,
      blocksDelivery: true,
      inputBlocked: true,
      remoteCard: agyModelResolveCard,
      description: "Antigravity could not resolve its model (\u201cFailed to resolve model selection\u201d) — waiting for a person",
    };
  }

  /** Any live agy trust prompt that is not being answered: never keyed, deliveries held (startup and runtime). */
  private trustHoldDialog(): RuntimeDialog {
    return {
      pattern: /Do you trust the contents of this project/,
      isActive: pane => agyTrustDialogState(pane) !== null,
      requestIdentity: pane => agyTrustCard(pane)?.identity ?? null,
      humanOnly: true,
      keys: [],
      holdOnly: true,
      blocksDelivery: true,
      inputBlocked: true,
      remoteCard: agyTrustCard,
      description: "Antigravity folder trust needs human confirmation",
    };
  }

  /** agy 1.5.32's approval families. Never keyed: the person chooses in the pane or via verified card. */
  private permissionHoldDialog(): RuntimeDialog {
    return {
      // The same families as the row matchers. This is only the prefilter; agyPermissionPromptActive is the gate.
      pattern: /Yes, allow |Yes, allow until |Yes, run |Yes, and always allow |Yes, grant permission|Yes, approve|No, and always deny |No, deny|No, decline|No, cancel/,
      isActive: agyPermissionPromptActive,
      requestIdentity: pane => agyPermissionCard(pane)?.identity ?? null,
      interactionKind: "permission",
      humanOnly: true,
      keys: [],
      holdOnly: true,
      blocksDelivery: true,
      inputBlocked: true,
      remoteCard: agyPermissionCard,
      remoteCardUsesPaneWidth: true,
      description: "Antigravity is asking for permission — waiting for a person",
    };
  }

  getRuntimeDialogs(): RuntimeDialog[] {
    return [
      {
        // Google may sample this after any completed turn. A single numeric
        // hotkey dismisses it; Enter would submit an empty follow-up prompt.
        // #4761: typed, not pasted. agy's Bubble Tea menus read a bracketed paste as pasted text, not as the key: in the
        // 1.5.22 rig the settings search dropped a pasted character and took the same one typed (as Grok's hotkeys, #2872).
        pattern: /^\s*\[1\] Good\s+\[2\] Fine\s+\[3\] Bad\s+\[0\] Skip\s*$/m,
        isActive: agyFeedbackSurveyActive,
        blocksDelivery: true,
        keys: ["0"],
        literalKeys: true,
        description: "Antigravity feedback survey — skip",
      },
      ...agyOnboardingDialogs(),
      this.trustHoldDialog(),
      this.permissionHoldDialog(),
      this.quotaLimitDialog(),
      {
        // M-3933: agy 1.5.20's error-retry prompt. Enter would resend the failed message (a pasted message would be lost
        // or the old one duplicated), so AgEnD never answers it: deliveries are held and, if it stays, a person is asked.
        pattern: new RegExp(AGY_RETRY_PROMPT.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")),
        isActive: agyRetryPromptActive,
        requestIdentity: pane => agyRetryPromptCard(pane)?.identity ?? null,
        humanOnly: true,
        keys: [],
        holdOnly: true,
        blocksDelivery: true,
        inputBlocked: true,
        remoteCard: agyRetryPromptCard,
        description: `Antigravity is asking to retry its last message ("${AGY_RETRY_PROMPT}") — waiting for a person`,
      },
      this.modelResolveHoldDialog(),
    ];
  }
}

// Escape on this version restores queued messages to the composer. Stop verifies their removal.
