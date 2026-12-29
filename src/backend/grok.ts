import { busyQueueReleases } from "../cli-registry.js";
import { LaunchVersion } from "./launch-version.js";
import { probeBackendVersion, versionBelow } from "../backend-availability.js";
import { randomUUID } from "node:crypto";
import { EFFORT_CAPABILITIES, readGrokEffortLevels } from "./effort-metadata.js";
import { flagEffort } from "./launch-effort.js";
import { readGrokModelCache } from "./grok-model-cache.js";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { cleanupGrokMcp, grokMcpLaunchEnv, writeGrokMcp } from "./grok-mcp.js";
import { type CliBackend, type CliBackendConfig, type ErrorPattern, type InputBox, type RuntimeDialog, type StartupDialog, resolveBinary, shellQuote, validateModel, warnIfModelMismatch } from "./types.js";
import { appendWithMarker, removeMarker } from "./marker-utils.js";
import { grokPermission, grokPermissionActive, grokPermissionCard, grokPermissionIdentity, grokTrust } from "./grok-permission.js";
import { selectionCard } from "../selection-card.js";
import { displayWidth } from "../ls-rows.js";
import { quotaLine, quotaPausedLine } from "../quota-notice.js";
import { clearGrokWeeklyReset, grokWeeklyResetDue, markGrokWeeklyTryAgainConsumed, noteGrokWeeklyLimitSeen, readGrokWeeklyReset } from "./grok-weekly-reset.js";

/** Session ids are UUIDs (e.g. "019f82d4-…"); guard before shell interpolation. */
const SESSION_ID_RE = /^[A-Za-z0-9-]+$/;
const MODEL_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:/-]*$/;

/** The weekly-limit picker is a paid-action modal, not an error line to dismiss. */
/**
 * Grok Build's weekly-limit modal (#2872). Every option it offers is paid or useless while the limit lasts:
 *
 *   ┃  You hit your weekly limit.
 *   ┃  1 (○) Upgrade tier      Upgrade to a higher tier for more usage
 *   ┃  2 (○) Buy more credits  Purchase credits to keep using Grok Build
 *   ┃  3 (○) Try Again         Resubmit the last prompt once you have usage again      (1.0.70; absent on older builds)
 *   ┃  ↑/↓ navigate · y copy                                                Enter:submit
 *   Tab:next answer  │  Esc:scrollback  │  Shift+x:dismiss
 *
 * Before the recorded reset: Shift+x (`X`) closes it with nothing selected (1.0.70 audit; after Esc use Tab
 * first). Never Enter, never a digit, never `y` — digit 3 does not move grok's highlight, and Enter on the default
 * (option 1, Upgrade) is a paid action. The modal leaves no error row, so the quota pause comes from dismissIncident.
 *
 * After the recorded reset: two Downs then Enter lands on Try Again. The list does not wrap (1.0.77 offline:
 * Down on option 3 stays on 3; Down×2 from option 2 is 2→3→3), so Down×2 from any start ends on option 3.
 * Daemon `capture-pane -p` has no reverse-video, so the cursor cannot be re-read; the sequence is the verified
 * start-independent path (fixtures `tests/fixtures/grok-1.0.77-weekly-reset/`). A failed Enter while still limited
 * re-shows the picker on option 1; the next scan Shift+x-pauses again.
 */
const GROK_LEGEND_QUESTION = /^Tab:next answer\s+│\s+Esc:scrollback\s+│\s+Shift\+x:dismiss$/;
const GROK_LEGEND_SCROLLBACK = /^Tab(?:\/Space)?:question\s+│\s+Ctrl\+e:collapse thinking\s+│\s+Ctrl\+x:shortcuts$/;
/** One option row: its number and label exactly; its description whole, or cut by grok with "…" on a narrow pane (80 columns). */
function grokOption(n: number, label: string, description: string) {
  const row = new RegExp(`^${n} \\(○\\) ${label}(?:\\s{2,}(\\S.*))?$`);
  return (line: string): boolean => {
    const m = row.exec(line);
    if (!m) return false;
    const d = m[1];
    return d === undefined || d === description || (d.endsWith("…") && description.startsWith(d.slice(0, -1)));
  };
}
function grokWeeklyLimitActive(pane: string, legend: "question" | "scrollback" | "either", opts?: { tryAgain?: boolean }): boolean {
  const pattern = /You hit your weekly limit\./;
  pattern.lastIndex = 0;
  if (!pattern.test(pane)) return false;
  const lines = pane.split(/\r?\n/).map(line => line.trimEnd());
  let end = lines.length - 1;
  while (end >= 0 && !lines[end].trim()) end--;
  if (end < 0) return false;
  const footer = lines[end].trim();
  const wantQuestion = legend === "question" || legend === "either";
  const wantScrollback = legend === "scrollback" || legend === "either";
  if (!((wantQuestion && GROK_LEGEND_QUESTION.test(footer)) || (wantScrollback && GROK_LEGEND_SCROLLBACK.test(footer)))) return false;

  const text = (line: string) => line.replace(/^\s*┃\s?/, "").trim();
  const first = Math.max(0, end - 14);
  const current = lines.slice(first, end + 1);
  const find = (predicate: (line: string) => boolean, from = 0) => {
    for (let i = from; i < current.length; i++) if (predicate(text(current[i]))) return i;
    return -1;
  };
  const title = find(line => line === "You hit your weekly limit.");
  const submit = find(line => /^↑\/↓ navigate · y copy\s+Enter:submit$/.test(line), title + 1);
  if (title < 0 || submit < 0) return false;
  // The WHOLE option list between the title and the footer, in order: exactly 1 Upgrade, 2 Credits and optionally
  // 3 Try Again. Any other numbered row anywhere (a new paid choice, a duplicate) makes it a modal we do not know.
  const options = current.slice(title + 1, submit).map((line, i) => ({ i: title + 1 + i, t: text(line) })).filter(r => /^\d+ \(/.test(r.t));
  const known = [grokOption(1, "Upgrade tier", "Upgrade to a higher tier for more usage"),
    grokOption(2, "Buy more credits", "Purchase credits to keep using Grok Build"),
    grokOption(3, "Try Again", "Resubmit the last prompt once you have usage again")];
  if (options.length < 2 || options.length > 3 || !options.every((r, k) => known[k](r.t))) return false;
  if (opts?.tryAgain && options.length !== 3) return false;
  const upgrade = options[0].i, credits = options[1].i;
  if (![title, upgrade, credits, submit].every(index => /^\s*┃/.test(current[index]))) return false;
  // The Grok keyboard legend must immediately follow the choice footer;
  // another composer or screen below the modal makes the old text stale.
  const between = current.slice(submit + 1).map(text).filter(Boolean);
  if (between.length !== 1) return false;
  if (legend === "question") return GROK_LEGEND_QUESTION.test(between[0]!);
  if (legend === "scrollback") return GROK_LEGEND_SCROLLBACK.test(between[0]!);
  return GROK_LEGEND_QUESTION.test(between[0]!) || GROK_LEGEND_SCROLLBACK.test(between[0]!);
}

type GrokTryAgainGate = { value: boolean; claimFailed: boolean };

function grokWeeklyLimitDialog(instanceDir: string, pending: GrokTryAgainGate): RuntimeDialog {
  const pattern = /You hit your weekly limit\./;
  return {
    pattern,
    keys: ["X"],
    literalKeys: true,
    description: "Grok Build weekly limit (Grok 週限) — Shift+x dismisses it, never an upgrade or credits",
    blocksDelivery: true,
    inputBlocked: true,
    verifyAfterKeys: true,
    autoResolutionKey: "grok-weekly-limit",
    answeredByAgend: true,
    // The user's wording (hmsg-0687db4d): one line, no name, no action suffix.
    dismissIncident: { type: "quota", action: "pause", message: "Grok weekly limit used up — paused", notice: quotaPausedLine("Grok", "weekly") },
    isActive: pane => grokWeeklyLimitActive(pane, "question"),
    answerDetail: () => {
      // The daemon has one autoResolvedDialogKey: this X claim replaces Try Again's. Drop the
      // in-flight pending flag so a later poll cannot send Down×2+Enter again on this episode.
      pending.value = false;
      noteGrokWeeklyLimitSeen(instanceDir);
      return null;
    },
  };
}

/**
 * After the recorded reset: Down×2 then Enter on Try Again.
 * Unique autoResolutionKey so a still-limited re-show falls through to Shift+x on the next scan.
 *
 * The list does not wrap (1.0.77 offline: Down on option 3 stays on 3, `down3.esc.txt`; Down×2 from option 2 is
 * 2→3→3, `from2-downx2.esc.txt`). Down×2 from any start therefore ends on Try Again (1→3, 2→3 clamped, 3→3), so
 * the sequence is start-independent. Daemon `capture-pane -p` has no SGR 7. A non-default start is reachable
 * (View/terminal arrows before the reset; a mid-sequence abort after one Down; a later auto-resolved dialog
 * overwriting the one-slot runtime claim so Try Again can run again in that spawn).
 *
 * Try Again is consumed on the reset file (`tryAgainConsumed`) independently of that one-slot claim, so an
 * ignored Shift+x cannot re-arm Enter against the same still-limited screen. Re-arm only for a new pause
 * episode (Shift+x after a consumed Try Again rewrites the clock). If that durable write fails, fail closed:
 * do not send Enter (claimFailed); Shift+x still matches.
 *
 * isActive has a side effect: when the modal is gone and pending is set it clears the reset file. The daemon
 * calls isActive from every probe and scan. A future "pure matcher" refactor must keep that clear — alpha
 * re-reads the pane before each key, so the clock cannot be dropped in answerDetail.
 */
function grokWeeklyLimitTryAgainDialog(instanceDir: string, pending: GrokTryAgainGate): RuntimeDialog {
  const pattern = /You hit your weekly limit\./;
  // Same array the daemon iterates after answerDetail. Main does not rematch before the first
  // key; emptying it on a failed durable claim is the fail-closed gate before Enter.
  const keys = ["Down", "Down", "Enter"];
  return {
    pattern,
    keys,
    description: "Grok Build weekly-limit reset (Grok 週限) — Try Again after the recorded reset",
    blocksDelivery: true,
    inputBlocked: true,
    verifyAfterKeys: true,
    autoResolutionKey: "grok-weekly-limit-try-again",
    answeredByAgend: true,
    // Stay matched through the Down×2+Enter sequence: answerDetail runs before the keys, and alpha re-reads the
    // pane before each key. Clearing the clock there made isActive false and sent nothing. Drop the clock once
    // the modal is gone (success, or the next Shift+x will write a fresh one). After the sequence, consumed
    // on the reset file keeps isActive false even if pending was cleared by the X fallback.
    isActive: pane => {
      const modal = grokWeeklyLimitActive(pane, "question", { tryAgain: true });
      if (!modal) {
        if (pending.value) {
          pending.value = false;
          clearGrokWeeklyReset(instanceDir);
        }
        pending.claimFailed = false;
        return false;
      }
      if (pending.value) return true;
      if (pending.claimFailed) return false;
      const rec = readGrokWeeklyReset(instanceDir);
      return rec !== null && Date.now() >= rec.resetAt && rec.tryAgainConsumed !== true;
    },
    answerDetail: () => {
      if (!markGrokWeeklyTryAgainConsumed(instanceDir)) {
        pending.claimFailed = true;
        pending.value = false;
        keys.length = 0;
        return { tryAgainConsumed: false };
      }
      pending.value = true;
      pending.claimFailed = false;
      return { tryAgainConsumed: true };
    },
  };
}

/**
 * Grok Build's free-usage modal (1.0.100 and 1.0.104). Every option is a paid upgrade:
 *
 *   ┃  You hit your free usage limit.
 *   ┃  1 (○) Upgrade to SuperGrok        For everyday coding and productivity tasks
 *   ┃  2 (○) Upgrade to SuperGrok Plus   Significantly higher usage and rate limits
 *   ┃  3 (○) Upgrade to SuperGrok Heavy  Get the most out of Grok Build. Highest usage limits.
 *   ┃  ↑/↓ navigate · y copy                                                Enter:submit
 *   Tab:next answer  │  Esc:scrollback  │  Shift+x:dismiss
 *
 * Shift+x (`X`) closes it with nothing selected. Never Enter, never a digit, never `y`:
 * Enter on the default (option 1) buys SuperGrok. There is no Try Again row. Esc is
 * scrollback and unbinds Shift+x. That footer gets Tab, which returns the picker, and
 * then the question-legend dialog sends X. X is not sent into the scrollback screen.
 */
const GROK_FREE_USAGE_TITLE = "You hit your free usage limit.";
function grokFreeUsageActive(pane: string, legend: "question" | "scrollback" = "question"): boolean {
  const pattern = /You hit your free usage limit\./;
  pattern.lastIndex = 0;
  if (!pattern.test(pane)) return false;
  const lines = pane.split(/\r?\n/).map(line => line.trimEnd());
  let end = lines.length - 1;
  while (end >= 0 && !lines[end].trim()) end--;
  if (end < 0) return false;
  const footer = lines[end].trim();
  const legendTest = legend === "scrollback" ? GROK_LEGEND_SCROLLBACK : GROK_LEGEND_QUESTION;
  if (!legendTest.test(footer)) return false;
  const text = (line: string) => line.replace(/^\s*┃\s?/, "").trim();
  const first = Math.max(0, end - 14);
  const current = lines.slice(first, end + 1);
  const find = (predicate: (line: string) => boolean, from = 0) => {
    for (let i = from; i < current.length; i++) if (predicate(text(current[i]!))) return i;
    return -1;
  };
  const title = find(line => line === GROK_FREE_USAGE_TITLE);
  const submit = find(line => /^↑\/↓ navigate · y copy\s+Enter:submit$/.test(line), title + 1);
  if (title < 0 || submit < 0) return false;
  // Exactly the three known upgrades, in order. Any extra or unknown numbered row is a modal we do not know.
  const options = current.slice(title + 1, submit).map((line, i) => ({ i: title + 1 + i, t: text(line) })).filter(r => /^\d+ \(/.test(r.t));
  const known = [
    grokOption(1, "Upgrade to SuperGrok", "For everyday coding and productivity tasks"),
    grokOption(2, "Upgrade to SuperGrok Plus", "Significantly higher usage and rate limits"),
    grokOption(3, "Upgrade to SuperGrok Heavy", "Get the most out of Grok Build. Highest usage limits."),
  ];
  if (options.length !== 3 || !options.every((r, k) => known[k]!(r.t))) return false;
  if (![title, options[0]!.i, options[1]!.i, options[2]!.i, submit].every(index => /^\s*┃/.test(current[index]!))) return false;
  const between = current.slice(submit + 1).map(text).filter(Boolean);
  return between.length === 1 && legendTest.test(between[0]!);
}
function grokFreeUsageDialog(): RuntimeDialog {
  const pattern = /You hit your free usage limit\./;
  return {
    pattern,
    keys: ["X"],
    literalKeys: true,
    description: "Grok free usage limit — Shift+x closes it",
    blocksDelivery: true,
    inputBlocked: true,
    verifyAfterKeys: true,
    autoResolutionKey: "grok-free-usage-limit",
    answeredByAgend: true,
    interactionKind: "grok_free_usage",
    dismissIncident: { type: "quota", action: "pause", message: "Grok free usage limit used up — paused", notice: quotaPausedLine("Grok", "free") },
    isActive: pane => grokFreeUsageActive(pane),
  };
}

/** Esc on the free-usage modal. Tab returns the picker; Shift+x is unbound until then. */
function grokFreeUsageScrollbackDialog(): RuntimeDialog {
  const pattern = /You hit your free usage limit\./;
  return {
    pattern,
    keys: ["\t"],
    literalKeys: true,
    description: "Grok free usage limit scrollback — Tab returns to the picker so Shift+x can close it",
    blocksDelivery: true,
    inputBlocked: true,
    verifyAfterKeys: true,
    autoResolutionKey: "grok-free-usage-scrollback",
    answeredByAgend: true,
    isActive: pane => grokFreeUsageActive(pane, "scrollback"),
  };
}

/** Esc unbinds Shift+x. Tab restores the picker on 1.0.77 and 1.0.88; 1.0.88 no longer accepts Space. */
function grokWeeklyLimitScrollbackDialog(): RuntimeDialog {
  const pattern = /You hit your weekly limit\./;
  return {
    pattern,
    keys: ["\t"],
    literalKeys: true,
    description: "Grok Build weekly limit scrollback (Grok 週限) — Tab returns to the picker so Shift+x can dismiss",
    blocksDelivery: true,
    inputBlocked: true,
    verifyAfterKeys: true,
    autoResolutionKey: "grok-weekly-limit-scrollback",
    answeredByAgend: true,
    isActive: pane => grokWeeklyLimitActive(pane, "scrollback"),
  };
}

/** 1.0.88 paints a composer behind sign-in, including when discovery is offline. Never type into it. */
/**
 * M-4044: "Subagents are still running. Stop them?" — what grok asks when Ctrl+C (AgEnD's cancel key) lands on a turn
 * that is waiting for a subagent (spawn_subagent with background false). Live on 1.0.70, 1.0.92 and 1.0.97. The options
 * are `1 Stop running`, `2 Continue to run` and two "Always" rows. 1.0.70 preselects Stop running; from 1.0.92 Continue
 * to run is preselected and rows 3 and 4 swapped. So the dialog is recognised by its question and its `1 … Stop running`
 * row, never by which row is preselected, and it must be the current bottom of the pane: no composer after the
 * question, and its own legend last.
 */
const GROK_STOP_SUBAGENTS_Q = "Subagents are still running. Stop them?";
const GROK_STOP_SUBAGENTS_ROW = /\b1 \([○●]\) Stop running\b/;
const GROK_STOP_SUBAGENTS_LEGEND = /Enter:confirm\s+│\s+Esc:keep running\s*$/;
/** M-4044: how long after AgEnD's own cancel key the dialog counts as the answer to that Stop. */
export const GROK_STOP_ANSWER_MS = 10_000;
export function grokStopSubagentsShowing(pane: string): boolean {
  const rows = pane.replace(/\r/g, "").split("\n").map(r => r.trimEnd()).filter(r => r.trim() !== "");
  if (!GROK_STOP_SUBAGENTS_LEGEND.test(rows.at(-1) ?? "")) return false;
  const tail = rows.slice(-14);
  const q = tail.findIndex(r => r.includes(GROK_STOP_SUBAGENTS_Q));
  if (q < 0) return false;
  const after = tail.slice(q);
  return after.some(r => GROK_STOP_SUBAGENTS_ROW.test(r)) && !after.some(r => /│\s*❯/.test(r));
}

// Ctrl+P overlays the live composer. Enter would select a command, possibly /always-approve.
function grokCommandsDialog(): RuntimeDialog {
  const pattern = /┌─ Commands ─+ \[✗\] ─┐/;
  return {
    pattern,
    isActive: pane => {
      if (!pattern.test(pane)) return false;
      const rows = pane.trimEnd().split(/\r?\n/);
      return rows.slice(-4).some(row => /│ +↑\/↓ nav +\| +Enter select +\| +Esc close +│/.test(row))
        && rows.slice(-3).some(row => /└─+┘/.test(row));
    },
    keys: [], holdOnly: true, inputBlocked: true, blocksDelivery: true,
    description: "Grok command palette",
  };
}

// The trust screen also paints the intro logo. Skip the logo shortcut on trust and composer screens.
const GROK_INTRO = /⣠⣾⠿(?![\s\S]*(?:❯|Do you trust the contents))/i;
const GROK_TRUST = /^[ \t]*Do you trust the contents of this directory\?[ \t]*$/im;
function grokTrustVisible(pane: string): boolean {
  return GROK_TRUST.test(pane) && !/│\s*❯/.test(pane);
}

// A question quoted above a permission card is not a trust prompt. Keep holding
// a changed choice layout when the directory warning still follows the question.
function grokTrustHolding(pane: string): boolean {
  if (!grokTrustVisible(pane)) return false;
  return grokTrust(pane) !== null ||
    /^[ \t]*Grok Build may run or modify contents in this directory,[ \t]*$/m.test(pane.slice(pane.search(GROK_TRUST)));
}

// The memory panel overlays the composer. Its background prompt remains visible
// even though typed keys (including t) now act on the panel.
function grokMemoryDialog(): RuntimeDialog {
  const pattern = /┌─ Memory ─+ \[✗\] ─┐/;
  return {
    pattern,
    isActive: pane => {
      if (!pattern.test(pane)) return false;
      const rows = pane.trimEnd().split(/\r?\n/);
      return /└─+┘/.test(rows.at(-1) ?? "")
        && /│ +t turn (?:on|off) +\| +Ctrl\+F fullscreen +\| +Esc close +│/.test(rows.at(-2) ?? "");
    },
    keys: [], holdOnly: true, inputBlocked: true, blocksDelivery: true,
    description: "Grok memory panel",
  };
}

/** S-678: Grok's sign-in screen: its menu, or the code to approve in a browser, down to the last row (1.0.77, 1.0.89 captures). */
export function grokSignInScreenActive(pane: string): boolean {
  const menu = grokSignInDialog();
  if (menu.isActive!(pane)) return true;
  const rows = pane.split(/\r?\n/).map(row => row.trim()).filter(Boolean);
  return /^ctrl\+q +quit$/.test(rows.at(-1) ?? "") && /^Waiting for approval\b/.test(rows.at(-2) ?? "")
    && rows.slice(-8).includes("Approve in your browser to finish signing in.");
}

function grokSignInDialog(): RuntimeDialog {
  const pattern = /^[ \t]*Sign in with Grok[ \t]+l[ \t]*\r?\n[ \t]*Quit[ \t]+q[ \t]*$/m;
  return {
    pattern,
    isActive: pane => pattern.test(pane)
      && /^[ \t]*Grok Build[ \t]+\d+\.\d+\.\d+(?:[^\r\n]*)$/.test(pane.trimEnd().split(/\r?\n/).at(-1) ?? ""),
    keys: [],
    blocksDelivery: true,
    inputBlocked: true,
    description: "Grok sign-in screen — wait for user authorization (no auto-dismiss)",
  };
}

/** Parse the text format emitted by `grok models`. */
export function parseGrokModelsOutput(output: string): import("./types.js").ModelOption[] {
  const models: import("./types.js").ModelOption[] = [];
  const seen = new Set<string>();
  let inModelList = false;

  for (const rawLine of output.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (/^Available models:\s*$/i.test(trimmed)) {
      inModelList = true;
      continue;
    }
    if (!inModelList || !trimmed) continue;

    const id = trimmed
      .replace(/^(?:[*•-]|\d+\.)\s*/, "")
      .replace(/\s+\(default\)\s*$/i, "")
      .trim();
    if (!MODEL_ID_RE.test(id) || !/^grok/i.test(id) || seen.has(id)) continue;
    seen.add(id);
    models.push({ id, label: id });
  }
  return models;
}

/** Rows Grok paints under the live box: the keyboard legend, a version/login line. */
const GROK_BOX_FOOTER_MAX_ROWS = 4;
/** Rows a box may hold before the reader stops believing it is one. */
const GROK_BOX_MAX_ROWS = 40;

/**
 * #3199: Grok Build's live input box, read as a region — the same kind of evidence
 * Claude Code's `readClaudeInputBox` (#1200) gives the daemon.
 *
 * The live box is a bottom-anchored `╭─…╮` / `│ ❯ … │` / `╰─…╯` triple whose
 * corners line up. Transcript echoes (`     ❯ <text>  <time>` above the box) are
 * never input. Trust, weekly-limit and approval cards use `┃` or no frame, so
 * they return null: `finishHumanReceipt` still refuses output-edge / unverified
 * proof, and forwards still require `delivered`.
 *
 * Captured from grok 1.0.52–1.0.70 audit panes (`tests/fixtures/grok-1.0.*-audit`)
 * and the watcher fixtures. A live draft is `06-after-cancel` (`│ ❯ stall forever b`).
 *
 * Borders are located by terminal column (`displayWidth`: CJK 2, combining `\p{M}` 0,
 * box-drawing 1). UTF-16 indexes are not columns: a CJK inner shifts the closer
 * left in the string, and a combining inner can put an extra `│` at the top `╮`'s
 * UTF-16 offset while the real closer (and an unsent id) sit further right.
 */
export function readGrokInputBox(pane: string): InputBox | null {
  const found = locateGrokInputBox(pane);
  if (!found) return null;
  const { box, rows, top } = found;
  // M-3098: a multi-line paste shows collapsed (`❯ [Pasted: 20 lines]`), its text in a preview card drawn just above
  // the box (`╭…╮` / `│<line>│` / `╰─ paste again or double-click to expand ─╯`). That card is the draft, not the
  // transcript: its rows (the envelope footer with the message_id among them) count as input, so an unsent paste can
  // never be read as an echo of a sent one. Live captures: tests/fixtures/grok-receipt-m3098/<ver>/20-long-draft.
  const collapsed = box.text.match(GROK_COLLAPSED_PASTE)?.length ?? 0;
  if (!collapsed) return box;
  const card = grokPastePreviewCard(rows, top);
  return { text: card ? `${box.text}\n${card}` : box.text, collapsedPastes: collapsed };
}

/** `[Pasted: 20 lines]`: Grok's collapsed paste in the box (1.0.70, 1.0.77). */
const GROK_COLLAPSED_PASTE = /\[Pasted: \d+ lines?\]/g;
/** Rows between a collapsed paste's preview card and the box (a busy status row, a blank). The card's rows may carry
 *  the transcript's scrollbar (`█`) at the pane's right edge. */
const GROK_PREVIEW_GAP_ROWS = 3;

/** The preview card's inner rows, joined; null when no framed card sits right above the box. */
function grokPastePreviewCard(rows: string[], boxTop: number): string | null {
  let bottom = -1;
  for (let i = boxTop - 1; i >= 0 && boxTop - i <= GROK_PREVIEW_GAP_ROWS + 1; i--) {
    if (/^\s*╰─.*╯(?:\s+█)?\s*$/.test(rows[i]!)) { bottom = i; break; }
  }
  if (bottom < 0) return null;
  const lines: string[] = [];
  for (let i = bottom - 1; i >= 0 && bottom - i <= GROK_BOX_MAX_ROWS + 1; i--) {
    const row = rows[i]!;
    if (/^\s*╭─+╮(?:\s+█)?\s*$/.test(row)) return lines.reverse().join("\n");
    const inner = /^\s*│(.*)│(?:\s+█)?\s*$/.exec(row);
    if (!inner) return null;
    lines.push(inner[1]!.trimEnd());
  }
  return null;
}

/**
 * M-3098: the AgEnD lead markers (`[agend-delivery-id:…]`, `[hid:…]`, legacy `[agend-human-id:…]`) Grok shows as
 * TAKEN, above the live box: the first row of a transcript echo (`     ❯ <marker>  <time>`) or a queued message
 * (`    #1 <marker> (+19 lines)`, a paste sent while a turn runs). Grok cuts an echo to three rows and a `…`, so an
 * envelope's trailing `(message_id: …)` footer is never on screen after Enter; its lead marker always is (live 1.0.70
 * and 1.0.77, tests/fixtures/grok-receipt-m3098). Box rows (`│ ❯ …`) and the preview card (`│[…`) never match.
 * Empty when there is no readable box: then nothing above it can be placed.
 */
export function readGrokTakenMarkers(pane: string): string[] {
  const found = locateGrokInputBox(pane);
  if (!found) return [];
  const markers: string[] = [];
  for (const row of found.rows.slice(0, found.top)) {
    const m = GROK_TAKEN_ROW.exec(row);
    if (m) markers.push(m[1]!);
  }
  return markers;
}
const GROK_TAKEN_ROW = /^ {2,}(?:❯|#\d+) (\[(?:agend-(?:delivery|human)-id|hid):[^\]\s]+\])(?: |$)/;

function locateGrokInputBox(pane: string): { box: InputBox; rows: string[]; top: number } | null {
  const rows = pane.replace(/\r/g, "").split("\n").map(row => row.trimEnd());
  let bottom = -1;
  for (let i = rows.length - 1, footer = 0; i >= 0; i--) {
    const row = rows[i]!;
    const left = row.indexOf("╰");
    const right = row.lastIndexOf("╯");
    if (left >= 0 && right > left) { bottom = i; break; }
    if (row.trim() !== "" && ++footer > GROK_BOX_FOOTER_MAX_ROWS) return null;
  }
  if (bottom < 1) return null;
  const leftIdx = rows[bottom]!.indexOf("╰");
  if (leftIdx < 0) return null;
  const leftCol = displayWidth(rows[bottom]!.slice(0, leftIdx));

  let top = -1;
  for (let i = bottom - 1; i >= 0 && bottom - i <= GROK_BOX_MAX_ROWS + 1; i--) {
    const row = rows[i]!;
    const atLeft = indexAtDisplayCol(row, leftCol);
    if (atLeft >= 0 && row[atLeft] === "╭" && row.lastIndexOf("╮") > atLeft) { top = i; break; }
    if (atLeft < 0 || row[atLeft] !== "│") return null;
  }
  if (top < 0 || bottom - top < 2) return null;
  // Inner `│` and the top `╮` line up in terminal columns. The bottom `╯` may sit
  // further right: a long model label (`Grok 4.5 (high) · always-approve`) grows
  // that row past the top rule (tests/fixtures/grok-watcher-idle.pane.txt).
  const rightIdx = rows[top]!.lastIndexOf("╮");
  const rightCol = displayWidth(rows[top]!.slice(0, rightIdx));
  const bottomRightCol = displayWidth(rows[bottom]!.slice(0, rows[bottom]!.lastIndexOf("╯")));
  if (rightCol <= leftCol || bottomRightCol < rightCol) return null;
  if (!frameAt(rows[top]!, leftCol, rightCol, "╭", "╮")) return null;

  const lines: string[] = [];
  for (let i = top + 1; i < bottom; i++) {
    const sides = frameAt(rows[i]!, leftCol, rightCol, "│", "│");
    if (!sides) return null;
    const content = rows[i]!.slice(sides.left + 1, sides.right);
    if (lines.length === 0) {
      const prompt = /^ ❯ ?(.*)$/.exec(content);
      if (!prompt) return null;
      lines.push(prompt[1]!.trimEnd());
    } else {
      if (!content.startsWith(" ")) return null;
      lines.push(content.slice(1).trimEnd());
    }
  }
  if (lines.length === 0) return null;
  return { box: { text: lines.join("\n").trimEnd(), collapsedPastes: 0 }, rows, top };
}

/** UTF-16 index of the first positive-width character whose display column starts at `col`. */
function indexAtDisplayCol(s: string, col: number): number {
  let display = 0;
  let i = 0;
  for (const ch of s) {
    const w = displayWidth(ch);
    if (w > 0) {
      if (display === col) return i;
      if (display > col) return -1;
      display += w;
    }
    i += ch.length;
  }
  return -1;
}

/** Cell-aligned `leftCh`/`rightCh` at `leftCol`/`rightCol`; leftover outside the frame is not a box. */
function frameAt(
  row: string,
  leftCol: number,
  rightCol: number,
  leftCh: string,
  rightCh: string,
): { left: number; right: number } | null {
  const left = indexAtDisplayCol(row, leftCol);
  const right = indexAtDisplayCol(row, rightCol);
  if (left < 0 || right <= left) return null;
  if (row[left] !== leftCh || row[right] !== rightCh) return null;
  if (row.slice(0, left).trim() !== "" || row.slice(right + 1).trim() !== "") return null;
  return { left, right };
}

/** The prefilter only; grokPermission / grokPermissionActive decide. */
const GROK_APPROVAL = /\((?:●|○)\)/;

/**
 * Grok Build (xAI) — https://docs.x.ai/build/cli
 *
 * IMPORTANT — why the interactive TUI, not `grok agent stdio`:
 * Grok Build exposes three surfaces: the interactive TUI (`grok`), headless
 * (`grok -p "<prompt>"`), and an ACP agent (`grok agent stdio`) that speaks
 * JSON-RPC over stdin/stdout. AgEnD drives a backend through a tmux PTY — it
 * scans human-readable pane text for ready/error patterns and injects
 * keystrokes (cancel key, slash commands). An ACP JSON-RPC agent has no
 * human-readable prompt, ready banner, or slash commands, so the CliBackend
 * interface does not map onto it. The interactive TUI is the correct surface,
 * the same choice made for codex/opencode/kiro.
 *
 * Phase 2: ready pattern, cancel/quit keys, /compact, context format, and the
 * device-flow login dialog were confirmed against a live grok session. Error
 * strings beyond the cancellation notice are still best-effort and may need
 * tuning.
 */
/** The models `grok models` lists today (1.0.77), for when neither the CLI nor its model cache can be read. */
export const GROK_FALLBACK_MODELS: readonly { id: string; label: string }[] = [
  { id: "grok-4.7", label: "grok-4.7" },
  { id: "grok-4.7-build-fast", label: "grok-4.7-build-fast" },
  { id: "grok-4.6", label: "grok-4.6" },
  { id: "grok-4.5", label: "grok-4.5" },
];

export class GrokBackend implements CliBackend {
  readonly binaryName = "grok";
  private binaryPath: string;
  // Cached from buildCommand/writeConfig so getSessionId() (which takes no args)
  // can scope to grok's per-cwd session directory.
  private workingDirectory?: string;
  /**
   * M-4044: one Stop of AgEnD's own, as one episode: armed when its cancel key was confirmed sent (Daemon.sendEscape);
   * `answering` once the modal was seen while armed — it then stays AgEnD's through both keys of the answer; spent when
   * the poller has delivered both keys (onAnswered), or the first time the modal is gone, or when the window ends unseen.
   * A modal still showing after that, an identical one replacing it, or a second one needs a second Stop.
   */
  private ownStop: { at: number; answering: boolean } | null = null;
  noteCancelSent(): void { this.ownStop = { at: performance.now(), answering: false }; }
  /** Whether the modal on `pane` answers AgEnD's own Stop. Advances the episode (see ownStop). */
  private ownStopFor(pane: string): boolean {
    const own = this.ownStop;
    if (!own) return false;
    const showing = grokStopSubagentsShowing(pane);
    if (own.answering) { if (!showing) this.ownStop = null; return showing; }
    if (performance.now() - own.at > GROK_STOP_ANSWER_MS) { this.ownStop = null; return false; }
    if (showing) own.answering = true;
    return showing;
  }
  /** Try-again keys are in flight: keep matching until the modal leaves (see grokWeeklyLimitTryAgainDialog). */
  private readonly grokWeeklyTryAgainPending: GrokTryAgainGate = { value: false, claimFailed: false };

  constructor(private instanceDir: string) {
    this.binaryPath = resolveBinary("grok");
  }

  /** #1811: what the last launch left out and why — the Log tab and daemon.log, never a channel. */
  private quietLaunchNotes: string[] = [];
  consumeQuietLaunchNotes(): string[] { const notes = this.quietLaunchNotes; this.quietLaunchNotes = []; return notes; }

  private readonly launchVersion = new LaunchVersion();
  async prepareLaunch(): Promise<void> {
    await this.launchVersion.prepare("grok", this.binaryPath, probeBackendVersion);
  }

  private deliverySessionId: string | null = null;
  workingSessionId(): string | null { return this.deliverySessionId; }
  getDeliverySessionId(): string | null { return this.deliverySessionId; }

  busyQueueSession(): string | null {
    return busyQueueReleases("grok")?.includes(this.launchVersion.current(this.binaryPath) ?? "") ? this.deliverySessionId : null;
  }

  busyQueueFits(wire: string): boolean {
    // Grok's five-line paste preview hides part of the draft. Wait for idle.
    return wire.split("\n").length < 5 && wire.split("\n").every(line => displayWidth(line) <= 108);
  }

  busyQueueDraft(pane: string, wire: string): boolean {
    const box = readGrokInputBox(pane);
    // The structural reader removes one space after │. Grok indents
    // continuation rows two more columns to align them with the first.
    const painted = wire.split("\n").map((line, i) => ((i ? "  " : "") + line).trimEnd()).join("\n");
    return !!box && !box.collapsedPastes && box.text === painted.trimEnd();
  }

  private launchResumes = false;
  resumesPreservedQuotaHistory(): boolean { return this.launchResumes; }
  /** The saved id is the newest session of the folder (getSessionId), whoever made it. */
  launchedConversation(): "folder" | "fresh" { return this.launchResumes ? "folder" : "fresh"; }

  /** M-5231: this launch skips permission prompts. False until a launch says so: an unknown launch never auto-approves. */
  private skipsPermissions = false;

  buildCommand(config: CliBackendConfig): string {
    const version = this.launchVersion.launch(this.binaryPath) ?? this.launchVersion.commandVersion(this.binaryPath);
    this.launchResumes = false;
    this.skipsPermissions = config.skipPermissions !== false;
    this.deliverySessionId = null;
    this.workingDirectory = config.workingDirectory;
    // Flags: -m/--model, --always-approve, -r/--resume <ID>, -p/--single, --no-auto-update.
    // --no-auto-update: an auto-update prompt on launch would corrupt ready detection.
    let cmd = `${grokMcpLaunchEnv(config, this.instanceDir)} ${this.binaryPath} --no-auto-update --no-leader`;
    // --always-approve auto-approves tool executions (documented flag). If a grok
    // build ignores it, getRuntimeDialogs() answers the card "Yes, proceed" (this request only).
    if (config.skipPermissions !== false) cmd += " --always-approve";
    // The 1.0.122 TUI defaults to auto-review. Select Ask even if the version probe failed.
    else cmd += " --permission-mode default";
    // Resume by explicit session id (verified: grok prints
    // "Resume this session with: grok --resume <uuid>" on exit — there is no
    // bare --continue that reliably resumes). The id is persisted by the daemon
    // from getSessionId(); skip on crash recovery (skipResume) for a clean start.
    if (!config.skipResume) {
      const sid = this.storedSessionId();
      if (sid) { cmd += ` --resume ${sid}`; this.launchResumes = true; this.deliverySessionId = sid; }
    }
    // #3810: select a UUID before launch; newest-cwd discovery cannot authorize a receipt.
    if (!this.deliverySessionId && version && !versionBelow(version, "1.0.62")) {
      this.deliverySessionId = randomUUID();
      cmd += ` --session-id ${this.deliverySessionId}`;
    }
    if (config.model) {
      const model = validateModel(config.model);
      warnIfModelMismatch("grok", model);
      cmd += ` --model ${shellQuote(model)}`;
    }
    // #1811: the configured effort, where this grok takes it (launch-effort.ts); else a quiet note.
    const effort = flagEffort("grok", config.effort, this.binaryPath, undefined, readGrokEffortLevels(config.model ?? null));
    if (effort.arg) cmd += effort.arg;
    this.quietLaunchNotes = effort.note ? [effort.note] : [];
    return cmd;
  }

  /** The daemon's persisted session id (written from getSessionId()), for --resume. */
  private storedSessionId(): string | null {
    try {
      const sid = readFileSync(join(this.instanceDir, "session-id"), "utf-8").trim();
      return SESSION_ID_RE.test(sid) ? sid : null;
    } catch { return null; }
  }

  writeConfig(config: CliBackendConfig): void {
    this.workingDirectory = config.workingDirectory;
    writeGrokMcp(config, this.instanceDir);

    // Fleet instructions → AGENTS.md marker block (Grok reads AGENTS.md project docs,
    // same convention as Codex). Additive + idempotent via the AGEND marker.
    if (config.instructions) {
      try {
        appendWithMarker(join(config.workingDirectory, "AGENTS.md"), config.instanceName, config.instructions);
      } catch { /* best effort */ }
    }
  }

  /** Numbered multi-line input shares the menu cursor glyph; require the actual bottom composer box and footer. */
  isDeliveryComposerPane(pane: string): boolean {
    const rows = pane.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "").replace(/\r/g, "").split("\n").map(row => row.trimEnd());
    const trim = () => { while (rows.length && !rows.at(-1)!.trim()) rows.pop(); };
    trim();
    const footer = rows.pop() ?? "";
    if (!/^\s*(?:Logged in\b.*|Shift\+Tab:mode\s*│\s*Ctrl\+x:shortcuts)\s*$/.test(footer)) return false;
    trim();
    if (!/^\s*╰─{10,}.*╯$/.test(rows.pop() ?? "")) return false;
    const input: string[] = [];
    while (/^\s*│.*│$/.test(rows.at(-1) ?? "")) input.unshift(rows.pop()!);
    if (!/^\s*╭─{10,}╮$/.test(rows.pop() ?? "")) return false;
    // The highlighted numbered row itself must be in the composer, never a card above an empty input box.
    return input.length > 0 && /^\s*│\s*❯(?:\s|│)/.test(input[0]!)
      && (!selectionCard(pane, "Grok") || /^\s*│\s*❯\s*\d{1,2}[.)]\s+\S/.test(input[0]!));
  }

  signInScreenActive(pane: string): boolean {
    return grokSignInScreenActive(pane);
  }

  getReadyPattern(): RegExp {
    // Verified: `❯` is the idle input prompt inside the TUI box; the Grok Build
    // header ("Grok Build" / "Grok <n>") also identifies the ready screen.
    // NOTE: the animated intro logo is pure braille/ANSI with no these markers —
    // do not broaden this to match the splash or idle detection never settles.
    return /❯|Grok \d|Grok Build/m;
  }

  /**
   * The live spinner line, which is on screen only while grok is working.
   *
   * Needed for the same reason claude-code needed one: the TUI keeps its input box
   * (and therefore `❯`) on screen the whole time it works, so the ready pattern is
   * effectively constant-true and `stuck` is unreachable — no hang notification,
   * and a frozen CLI reported as idle, which clears pending work.
   *
   * Measured rather than assumed. I triggered a read-only task on a live grok
   * instance and sampled its pane every second for 90s: 27 distinct frames, and the
   * ready pattern matched **every** working frame. The spinner separates them
   * cleanly — frames 1-25 (working) match this, frames 0 and 26 (before and after)
   * do not. Captured shapes:
   *
   *   ⠹ Waiting for response… 5s        …  ⇣2k [stop]
   *   ⠼ Thinking… 3.0s                  …  ⇣2k [stop]
   *
   * Anchored on the braille spinner glyph, which does not occur in agent prose. The
   * cost is asymmetric — a false positive on a *stable* pane would pin the instance
   * in `working` forever — so `◆ Thought for 1.8s` (past tense, no ellipsis) and
   * `I waited… 30s for the build` are both rejected.
   */
  getBusyPattern(): RegExp {
    // The turn-status spinner line always ends with [stop] (and sometimes [↓][stop]).
    // Confirmed from all fixtures in grok-1.0.52-audit/ and grok-1.0.60-audit/:
    //   ⠴ Waiting for response… 3.0s         3.0s ⇣1.33k [stop]
    //   ⠦ Compacting…                          4.9s ⇣1.20k [stop]
    //   ⠹ Server error (500) | Retrying…       7.0s ⇣1.45k [stop]
    //   ⠼ Run Read `/…/install-sh…`… 0.1s     3m19s ⇣24.4k [↓][stop]
    //
    // The Watchers panel uses braille glyphs too, but its lines do NOT end with [stop]:
    //   ⠴ Monitor Watch PR 2315 merge…        45.2s        ← no [stop]
    //   ⠸ Waiting for PR 2315 merge…          2h01m        ← no [stop]
    //
    // Using [stop] as the discriminator is more robust than a verb whitelist:
    // it works for any present or future Grok status verb (including tool names
    // like "Run", "Read", "Write" that start with common English words that could
    // also appear in watcher titles).
    return /^[ \t]*[\u2800-\u28FF]\s+\S[^\n]*…[^\n]*\[stop\]/mu;
  }

  /**
   * #3199: the live input box, read structurally (`readGrokInputBox`). Same role as
   * Claude Code's `readInputRow` (#1200): a unique-id echo is only a human-receipt
   * proof when this reader can still see the boxed `❯`. Dialogs have no box.
   */
  readInputRow(pane: string): InputBox | null {
    return readGrokInputBox(pane);
  }

  /** M-3098: the lead markers Grok shows as taken (echoed or queued) above the live box. */
  readTakenMarkers(pane: string): string[] {
    return readGrokTakenMarkers(pane);
  }

  getErrorPatterns(): ErrorPattern[] {
    // NOTE: "Turn cancelled by user" is NORMAL behaviour (user interrupt), not an
    // error — none of the patterns below match it, and none should be added that do.
    //
    // Real Grok error line format (fixtures in tests/fixtures/grok-1.0.60-audit/):
    //   All errors appear on lines prefixed with ┃ (U+2503), the Grok box border.
    //
    //   429:  ┃  Retry failed: rate_limit_error: Rate limit exceeded
    //         ┃  Retry failed: rate_limit_error: rate limit exceeded; too many requests
    //
    //   401:  ┃  Authentication required: … (no status code on screen — intentionally
    //         NOT pattern-matched here; auth is verified via grok models as a second
    //         opinion, LOGIN_FLOWS.grok.authCheck. See tests/grok-1.0.52-audit.test.ts
    //         "grok auth" describe block. #1792 follow-up.)
    //
    //   402/quota: handled by the weekly-limit dialog (WEEKLY), not a pattern here.
    //   403-usage: "Request denied (403): usage limit reached" — intentionally idle
    //              per audit (#1792 follow-up).
    //
    // Only rate_limit is anchored on ┃; auth and quota use the original broader
    // patterns because the audit pinned them as not-error (idle) and the agent
    // auth flow uses a second-opinion check rather than a bare pattern match.
    return [
      {
        // 429: two confirmed formats (fixtures in tests/fixtures/grok-1.0.60-audit/):
        //   1.0.60: "┃  Retry failed: rate_limit_error: …"
        //   1.0.52: "┃  Retry failed: Some resource has been exhausted: Your team has exceeded
        //            ┃  its rate limit. Please try again later."  (wraps at 80col)
        //
        // Require the specific known payload — either `rate_limit_error:` on the Retry
        // line, or the exhausted-resource sentence (which may wrap to a ┃ continuation).
        // This prevents matching unrelated ┃ Retry blocks followed by ┃ lines that merely
        // contain the word "rate_limit" (e.g. a function call like scan_rate_limit()).
        // Consume one required continuation separator; the rest of that line already allows whitespace.
        // Repeating two overlapping whitespace consumers here makes crafted pane text backtrack exponentially.
        pattern: /^[ \t]*┃[ \t]+Retry failed:[ \t]+(?:rate_limit_error:|Some resource has been exhausted:[^\n]*(?:\n[ \t]*┃[ \t][^\n]*)*?rate limit)/im,
        type: "rate_limit",
        action: "failover",
        message: "Grok rate limit reached",
      },
      // Compaction can report a quota denial as Unauthorized (401). The framed
      // error's payload takes precedence over that status; a plain auth failure
      // stays below. Bound the continuation to four adjacent box rows, including
      // the 80-column "out of" / "credits" wrap captured on 1.0.89.
      {
        pattern: /^[ \t]*┃[ \t]+Compaction failed:[^\r\n]*(?:\r?\n[ \t]*┃[ \t][^\r\n]*){0,4}?(?:usage(?:[ \t]+|\r?\n[ \t]*┃[ \t]+)limit(?:[ \t]+|\r?\n[ \t]*┃[ \t]+)reached|out(?:[ \t]+|\r?\n[ \t]*┃[ \t]+)of(?:[ \t]+|\r?\n[ \t]*┃[ \t]+)credits)/im,
        type: "quota",
        action: "notify",
        message: "Grok quota/credits exhausted",
        notice: () => quotaLine("Grok", "quota_credits"),
      },
      // 401: intentionally broad backstop; the primary gate is LOGIN_FLOWS.grok.authCheck.
      // The 1.0.52 audit pinned this screen as idle (no auth error raised), so this
      // pattern fires only if future CLI versions show a status code (#1792 follow-up).
      { pattern: /unauthorized|authentication (failed|error)|\b401\b/i, type: "auth_error", action: "pause", message: "Grok authentication error" },
      // quota: the weekly-limit dialog handles the modal; this is a backstop for any
      // plain-text quota message the dialog doesn't catch. The 403-usage form is idle
      // per the audit (#1792 follow-up).
      { pattern: /quota|insufficient credits|out of credits/i, type: "quota", action: "notify", message: "Grok quota/credits exhausted", notice: () => quotaLine("Grok", "quota_credits") },
      // #1066: the server refuses an outdated CLI (HTTP 426, Upgrade Required):
      //   Request failed (426) — Your Grok CLI version (1.0.5) is outdated.
      //   Please update to version 1.0.13 or later via `grok update` or …
      // Neither failover nor a pause helps: only `grok update` does, so tell
      // the operator what to run, on every occurrence (each refused request).
      // Anchored on the server's own wording, spaced to survive a pane wrap —
      // not a bare `426`, which a diff's line numbers or prose also contain.
      {
        pattern: /Your\s+Grok\s+CLI\s+version\s+\(\s*v?(\d+(?:\.\d+)+)\s*\)\s+is\s+outdated\b(?:[\s\S]{0,160}?update\s+to\s+version\s+v?(\d+(?:\.\d+)+))?|Request\s+failed\s+\(426\)/i,
        type: "outdated_cli",
        action: "notify",
        skipCooldown: true,
        message: "Grok CLI is outdated — run `grok update`",
        formatMessage: (m) => {
          const [, current, required] = m;
          return `Grok CLI is outdated${current ? ` (${current})` : ""} — run \`grok update\``
            + (required ? ` (needs ${required} or later)` : "");
        },
      },
    ];
  }

  getStartupDialogs(): StartupDialog[] {
    const dir = this.instanceDir;
    return [
      grokCommandsDialog(),
      grokMemoryDialog(),
      // After the recorded reset: Try Again (question) or Tab (scrollback) first so the ready pattern cannot
      // mistake "Grok Build" in the credits row for a composer. Hold is the fallback (before the reset, and if
      // Try Again is already claimed this launch). Never a paid option from startup.
      grokWeeklyLimitTryAgainDialog(dir, this.grokWeeklyTryAgainPending),
      { ...grokWeeklyLimitScrollbackDialog(),
        isActive: pane => grokWeeklyLimitActive(pane, "scrollback") && grokWeeklyResetDue(dir) },
      { ...grokWeeklyLimitDialog(dir, this.grokWeeklyTryAgainPending), keys: [], holdOnly: true, verifyAfterKeys: false, answeredByAgend: false, dismissIncident: undefined, literalKeys: undefined,
        isActive: pane => grokWeeklyLimitActive(pane, "either"),
        heldReason: () => { noteGrokWeeklyLimitSeen(dir); return null; } },
      // Same rule as the weekly hold: the ready pattern matches "Grok Build" in the Heavy row, so this
      // must block delivery. Needs you names Shift+x. The runtime scanner dismisses with that key.
      { ...grokFreeUsageDialog(), keys: [], holdOnly: true, verifyAfterKeys: false, answeredByAgend: false, dismissIncident: undefined, literalKeys: undefined },
      { ...grokFreeUsageScrollbackDialog(), keys: [], holdOnly: true, verifyAfterKeys: false, answeredByAgend: false, literalKeys: undefined },
      // Animated intro logo (spinning braille X). It redraws continuously, so
      // AgEnD's idle detector (2s of silence) never fires and messages queue
      // forever. User-confirmed fix: one Enter skips to the ready prompt.
      // Negative lookahead for ❯ so we don't re-submit on the post-logo welcome
      // screen, which still shows the same braille art above the input box.
      {
        pattern: GROK_INTRO,
        keys: ["Enter"],
        description: "Grok intro logo — skip to prompt",
      },
      // Workspace trust confirmation ("Do you trust the contents of this directory?")
      // appears BEFORE the login screen — auto-approve with the 'y' hotkey.
      // Only the complete known screen, checked again under the pane lock.
      { pattern: GROK_TRUST, isActive: pane => grokTrustVisible(pane) && grokTrust(pane) !== null,
        inputBlocked: true, keys: ["y"], description: "Grok workspace trust — auto-approve" },
      { pattern: /Do you trust the contents/i, isActive: pane => /Do you trust the contents/i.test(pane) && !/│\s*❯/.test(pane) && grokTrust(pane) === null, keys: [], holdOnly: true,
        blocksDelivery: true, inputBlocked: true, description: "Grok workspace trust (an unknown screen) — waiting for a person" },
      // Device-flow login is BLOCKING and cannot be auto-dismissed — the user must
      // approve externally. Empty keys => the daemon sends nothing but treats the
      // screen as "not ready yet" and keeps polling, so the login screen is never
      // mistaken for the idle prompt. (The "[Click here to Upgrade]" banner is
      // non-blocking and is intentionally NOT listed — nothing to dismiss.)
      { pattern: /Waiting for approval|Log in to continue|device.*approval/i, keys: [], description: "Grok device-flow login — wait for user authorization (no auto-dismiss)" },
      grokSignInDialog(),
    ];
  }

  getContextUsage(): number | null {
    // Grok shows context as "12K / 500K" (used / total) in the TUI, not in a file.
    // getContextUsage() has no pane access, so parsing lives in the pane scanners
    // (parseContextPercent in topic-commands.ts + defaultParser in cli.ts), which
    // is what /ctx and `agend ls` use. Nothing file-based to report here.
    return null;
  }

  getSessionId(): string | null {
    // grok stores sessions per working directory (verified):
    //   ~/.grok/sessions/<encodeURIComponent(cwd)>/<session-uuid>/{events.jsonl,…}
    // Scoping by cwd means multiple concurrent grok instances (distinct cwds)
    // never pick up each other's session. Return the UUID of the most-recently
    // ACTIVE session in this instance's cwd for the daemon to persist (--resume).
    if (!this.workingDirectory) return null;
    try {
      const base = join(homedir(), ".grok", "sessions", encodeURIComponent(this.workingDirectory));
      let newestId: string | null = null;
      let newestMtime = -1;
      for (const name of readdirSync(base)) {
        // Session dirs are named by UUID; skip prompt_history.jsonl etc.
        if (!SESSION_ID_RE.test(name) || name.length < 8) continue;
        const sessionDir = join(base, name);
        let st;
        try { st = statSync(sessionDir); } catch { continue; }
        if (!st.isDirectory()) continue;
        // Activity = latest INNER-file mtime. The dir's own mtime doesn't move on
        // append AND is misleadingly recent for a just-created dir, so it must NOT
        // outweigh a resumed older session whose logs were just appended. Only fall
        // back to dir mtime when the session has no inner files yet.
        let activity = -1;
        try {
          for (const f of readdirSync(sessionDir)) {
            try { const m = statSync(join(sessionDir, f)).mtimeMs; if (m > activity) activity = m; } catch { /* skip */ }
          }
        } catch { /* unreadable dir */ }
        if (activity < 0) activity = st.mtimeMs;
        if (activity > newestMtime) { newestMtime = activity; newestId = name; }
      }
      return newestId;
    } catch { return null; }
  }

  getRuntimeDialogs(): RuntimeDialog[] {
    const dir = this.instanceDir;
    // M-4044: the Stop episode this dialog object found active; its answer spends that episode and no newer one.
    let answering: { at: number; answering: boolean } | null = null;
    return [
      grokCommandsDialog(),
      grokMemoryDialog(),
      // Startup owns the trust decision. Runtime only holds input until the prompt disappears.
      { pattern: GROK_TRUST, isActive: grokTrustHolding, keys: [], holdOnly: true,
        blocksDelivery: true, inputBlocked: true, description: "Grok workspace trust" },
      // Same intro-logo skip as startup: if a respawn/crash leaves the pane on the
      // spinning splash, the 5s error-monitor cycle dismisses it without waiting
      // for the next full start sequence.
      {
        pattern: GROK_INTRO,
        keys: ["Enter"],
        description: "Grok intro logo — skip to prompt",
      },
      // After the recorded reset, Try Again first (unique autoResolutionKey). Shift+x still matches so a
      // still-limited re-show pauses again. Before the reset, only Shift+x — never a paid option.
      grokWeeklyLimitTryAgainDialog(dir, this.grokWeeklyTryAgainPending),
      grokWeeklyLimitDialog(dir, this.grokWeeklyTryAgainPending),
      grokWeeklyLimitScrollbackDialog(),
      grokFreeUsageScrollbackDialog(),
      grokFreeUsageDialog(),
      grokSignInDialog(),
      // M-4044: AgEnD's own Stop met "Subagents are still running. Stop them?": the person asked to stop, so stop them
      // too — row 1 by its number (the same row in every version), then Enter. Only right after AgEnD's own cancel key.
      // literalKeys: "1" is typed as a key, never pasted (a paste submits its own Enter).
      { pattern: /Subagents are still running\. Stop them\?/,
        isActive: pane => { const own = this.ownStopFor(pane); answering = own ? this.ownStop : null; return own; },
        keys: ["1", "Enter"], literalKeys: true, blocksDelivery: true, answeredByAgend: true,
        onAnswered: () => { if (answering && this.ownStop === answering) this.ownStop = null; answering = null; },
        description: "Grok 'Subagents are still running. Stop them?' after AgEnD's Stop — Stop running" },
      // The same question opened by someone else's Ctrl+C (an attached pane): theirs to answer; held, never answered.
      { pattern: /Subagents are still running\. Stop them\?/, isActive: pane => grokStopSubagentsShowing(pane) && !this.ownStopFor(pane),
        keys: [], holdOnly: true, inputBlocked: true, blocksDelivery: true,
        description: "Grok 'Subagents are still running. Stop them?' — waiting for a person" },
      // M-5231 (decision e836a515): the tool-approval card. Skip mode passes --always-approve; a card that comes up anyway
      // gets "Yes, proceed" (this request only), on a verified ●, one step a poll — never "don't ask again". In manual
      // mode, or when the launch is unknown, a person answers it, and no delivery's Enter can.
      ...(this.skipsPermissions ? ([["Down", -1], ["Up", 1], ["Enter", 0]] as const).map(([key, side]): RuntimeDialog => ({
        pattern: GROK_APPROVAL, requestIdentity: grokPermissionIdentity, keys: [key], blocksDelivery: true, inputBlocked: true, answeredByAgend: true,
        isActive: pane => { const card = grokPermission(pane); return !!card?.focused && Math.sign(card.cursor - card.once) === side; },
        description: key === "Enter" ? "Grok tool approval — this request only" : "Grok tool approval — move to the one-time choice",
      })) : []),
      { pattern: GROK_APPROVAL, isActive: grokPermissionActive, requestIdentity: grokPermissionIdentity, interactionKind: "permission", keys: [],
        holdOnly: true, blocksDelivery: true, inputBlocked: true, remoteCard: grokPermissionCard,
        description: "Grok is asking for permission — waiting for a person" },
    ];
  }

  // grok has no slash quit command — it quits via the Ctrl+Q key chord (getQuitKey).
  getQuitCommand(): string | null { return null; }
  getQuitKey(): string { return "C-q"; }
  // #1792: Quit is a double press within 1000 ms (grok's own keyboard docs since
  // at least 1.0.46; live on 1.0.50 and 1.0.52). One Ctrl+Q only paints
  // "Ctrl+q:press again to quit", so every stop and pause fell through to the
  // SIGTERM fallback. The daemon spaces the presses 250 ms apart.
  getQuitKeyPresses(): number { return 2; }

  // Trailing space commits the exact slash command before Grok's autocomplete
  // can expand the partial token to `/compact-mode`.
  getCompactCommand(): string { return "/compact "; }
  getClearCommand(): string { return "/new"; }

  // Verified: grok interrupts generation on Ctrl+C.
  getCancelKey(): string { return "C-c"; }

  // `--reasoning-effort` (alias `--effort`) plus a `/effort` TUI command —
  // verified from `grok --help` and the binary's command table on 2026-08-02.
  // The help does not enumerate values, so only the canonical three are offered;
  // grok rejects an unknown level itself rather than us guessing a wider set.
  getEffortStrategy(): "runtime" | "restart" | "unsupported" { return EFFORT_CAPABILITIES["grok"].strategy; }
  getEffortLevels(): string[] { return [...EFFORT_CAPABILITIES["grok"].levels]; }

  // Fleet first attempts the version-gated, verified inline path (M-3180); restart is the conservative fallback.
  getModelSwitchStrategy(): "runtime" | "restart" { return "restart"; }

  async listModels(): Promise<import("./types.js").ModelOption[]> {
    // Verified format:
    //   Available models:
    //     * grok-4.5 (default)
    try {
      const out = execFileSync(this.binaryPath, ["models"],
        { encoding: "utf-8", timeout: 5000, stdio: ["ignore", "pipe", "ignore"] });
      const models = parseGrokModelsOutput(out);
      if (models.length) return models;
    } catch { /* fall back to grok's own model cache, then the documented set */ }
    // The CLI could not be asked: grok's models_cache.json (what it fetched for this account) is the next best list,
    // then the models it lists today (`grok models` on 1.0.77).
    const cached = await readGrokModelCache();
    if (cached.length) return cached;
    return GROK_FALLBACK_MODELS.map(model => ({ ...model }));
  }

  async probeCLIEnv() {
    const { probeCliVersion } = await import("./types.js");
    // `grok models` prints "Default model: grok-4.5" above the list (verified).
    let currentModel: string | undefined;
    try {
      const out = execFileSync(this.binaryPath, ["models"],
        { encoding: "utf-8", timeout: 5000, stdio: ["ignore", "pipe", "ignore"] });
      currentModel = out.match(/Default model:\s*(\S+)/i)?.[1];
    } catch { /* best effort */ }
    return { version: probeCliVersion(this.binaryPath), models: await this.listModels(), currentModel };
  }

  cleanup(config: CliBackendConfig): void {
    cleanupGrokMcp(config, this.instanceDir);

    // Remove fleet instructions marker block from AGENTS.md.
    try {
      removeMarker(join(config.workingDirectory, "AGENTS.md"), config.instanceName);
    } catch { /* best effort */ }
  }
}
