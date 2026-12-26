import { EFFORT_CAPABILITIES } from "./effort-metadata.js";
import { promisify } from "node:util";
import { execFile } from "../child-process.js";
import { CONNECTORS_ONLY_LIST_TIMEOUT_MS, connectorsOnlyStatus, museListedServers, type ConnectorsOnlyStatus } from "../agend-connectors-only.js";
import { basename, join, resolve } from "node:path";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, statSync, writeFileSync, chmodSync, lstatSync, readlinkSync, symlinkSync, renameSync, unlinkSync } from "node:fs";
import { homedir } from "node:os";
import { createHash, randomBytes } from "node:crypto";
import { type CliBackend, type CliBackendConfig, type ErrorPattern, type InputBox, type InputDraft, type InputUnavailableTransient, type ModelOption, type RemoteCardOption, type RemoteQuestionCard, type RuntimeDialog, type StartupDialog, resolveBinary, shellQuote, validateModel, warnIfModelMismatch } from "./types.js";
import { appendWithMarker, removeMarker } from "./marker-utils.js";
import { quotaLine } from "../quota-notice.js";

/** Session ids are UUIDs (e.g. "01a0c784-fb91-…"); guard before shell interpolation. */
const SESSION_ID_RE = /^[0-9a-fA-F-]{8,}$/;

/**
 * Enough of a session log to reach the `route_facts` record that names the
 * working directory. Measured on a live session: `"cwd"` landed at byte 3899 of
 * a 450KB log, at sequence 4. 65,536 decoded characters is ~16x that headroom
 * and keeps the scan cheap even with dozens of sessions on disk.
 */
const SESSION_HEAD_CHARS = 65_536;

/** Read the workspace a session was started in, without reading the whole log. */
export function museSessionCwd(head: string): string | null {
  return head.match(/"cwd":"((?:[^"\\]|\\.)*)"/)?.[1]?.replace(/\\(.)/g, "$1") ?? null;
}

/**
 * Bounded head read: the first `maxChars` UTF-16 code units of a file,
 * decoded as UTF-8, without reading the whole file (#1228: session logs grow
 * past hundreds of KB while discovery only needs the `route_facts` head).
 * The bound is decoded characters, not bytes — exactly what the old
 * readFileSync-then-slice produced, so a log whose head is mostly multibyte
 * text stays discoverable. Bytes are pulled in 64KB chunks and decoded with a
 * streaming decoder (a character split across a chunk boundary still decodes
 * intact); the byte budget is bounded by ~64KB per 16K ASCII chars and at most
 * ~320KB for a head of pure 4-byte characters. Returns null when the file
 * cannot be opened or read. Synchronous blocking I/O like the other store
 * readers — never on the fleet event loop.
 */
export function readFileHeadSync(filePath: string, maxChars: number): string | null {
  if (!(maxChars >= 1)) return "";
  let fd: number | undefined;
  try {
    fd = openSync(filePath, "r");
    // ignoreBOM: the old Buffer.toString kept a leading U+FEFF, so the
    // equivalence with full-read-then-slice holds for BOM files too (#1281).
    const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
    const chunk = Buffer.alloc(65_536);
    let head = "";
    for (;;) {
      if (head.length >= maxChars) break;
      let nread: number;
      try {
        nread = readSync(fd, chunk, 0, chunk.length, null);
      } catch {
        return null;
      }
      if (nread <= 0) {
        head += decoder.decode(); // EOF: flush any buffered partial character
        break;
      }
      head += decoder.decode(chunk.subarray(0, nread), { stream: true });
    }
    return head.slice(0, maxChars);
  } catch {
    return null;
  } finally {
    if (fd !== undefined) { try { closeSync(fd); } catch { /* already closed */ } }
  }
}

const MUSE_SEPARATOR = /^─{10,}\s*$/;
/**
 * The status bar's own grammar, not merely "some indented text": the model id
 * first, then at least one more ` · `-joined field
 * (`  muse-spark-1.3-contributor · high · ~/cwd · Launch overrides`). A chooser
 * drawn under the box (`  1 Allow`) or any other indented row cannot pass for it.
 */
function isMuseStatusBar(row: string): boolean {
  // Split at literal separators before checking fields: repeated regex fields
  // let adjacent whitespace be repartitioned exponentially on malformed tails.
  const fields = row.split("·");
  if (fields.length < 2 || !/^\s{1,4}\S+\s+$/.test(fields[0]!)) return false;
  return fields.slice(1).every((field, index) => /^\s+\S/.test(field)
    && (index === fields.length - 2 || /\s$/.test(field)));
}
/**
 * Menu chrome muse draws for its dialogs and pickers. The picker chrome is muse
 * 1.4.0's list component, captured live on its login menu (2026-09-28):
 *   Log in with browser · Enter to choose     (the selected row)
 *   Set an API key
 *   ↓↑ to select · Esc to quit                (the hint row)
 */
const MUSE_DIALOG_CHROME = /Allow this (?:tool|command)|Approve this (?:tool|command)|^\s*[>❯]?\s*1\s+(?:Allow|Approve|Trust)\b|Use Up\/Down|Esc (?:quits|to cancel|to reject)|↓↑ to select|·\s*Enter to choose\b/i;
/** The status bar is one row; a long cwd in a narrow pane wraps it onto a few more. */
const MUSE_MAX_STATUS_ROWS = 4;
/**
 * #1717: extended bottom-region depth, but ONLY for a terminals-panel-headed
 * block (header + running tasks + bar). A long wrapped bar still fails closed
 * past MUSE_MAX_STATUS_ROWS (#958): the extension below accepts a deeper
 * separator only when the row right after it is the panel header.
 */
const MUSE_MAX_PANEL_DEPTH = 8;
/**
 * #1717: while a background task runs, muse draws a terminals panel between
 * the input box's bottom separator and the status bar (live 1.4.6,
 * tests/fixtures/muse-1.4.6/prod-background-work.pane.txt):
 *   main · ↓ to select
 *   └ ◆ Wait in the background  running   11s
 * The header ends in `↓ to select` — note the single arrow, which is NOT the
 * dialog chrome's `↓↑ to select`. The timer redraws every second, which is
 * exactly the periodic-redraw case. The composer above stays free, so the
 * panel must not fail the idle proof — but only this shape passes: anything
 * else under the separator still fails closed.
 */
const MUSE_TERMINALS_HEADER = /^.+· ↓ to select\s*$/;
const MUSE_TERMINAL_TASK_ROW = /^[└├]\s+.*\brunning\b\s+(?:\d+(?:\.\d+)?[hms]\s*)+\s*$/;
/** The working line's timer: `◇ Thinking (2s · esc to interrupt)`. */
const MUSE_BUSY = /^ *[◇◆◈] (?:Thinking|Calling tools) \(esc to interrupt\) *$|\(\s*(?:\d+(?:\.\d+)?[hms]\s*)+·\s*esc to interrupt\s*\)/m;
const MUSE_MAX_INPUT_ROWS = 200;
/**
 * M-4323: the queue's header row (live 1.4.28): `◆ Queued input · ↑ to edit · esc to send now` while a run is active
 * and the box is empty; the bare `◆ Queued input` while the box holds a draft.
 */
const MUSE_QUEUE_HEADER = /^◆ Queued input(?: · ↑ to edit(?: · esc to send now)?)?\s*$/;
/** M-4323: a paste muse shows collapsed, in the box and in the queue (live 1.4.28: 919 characters drew in full, 1,366 collapsed). */
const MUSE_COLLAPSED_PASTE = /\[Pasted Content \d+ chars\]/g;

/** SGR only. `tmux capture-pane -e` keeps these; production `-p` does not. */
function stripSgr(s: string): string {
  return s.replace(/\x1b\[[0-9;:]*m/g, "");
}

/**
 * Muse empty-composer rotating hints. 1.4.12-R6909.1 catalog (offset 8596268)
 * plus two added in 1.4.14-R7309.1 (offsets 11216301 / 11216047). A prefix,
 * a suffix, or extra characters is typed input (#2520).
 *
 * #3588: the rest of the same feature-tip catalog. After a turn muse asks the
 * model to pick ONE tip from this list ("You are picking one optional feature
 * tip…") and draws it in the empty composer — the slash-command and key tips
 * too (tests/fixtures/muse-1.4.15/tip-*.pane.txt, the same on 1.4.14). Without
 * them a parked pane showing one read as a typed draft and never proved idle.
 */
const MUSE_EMPTY_COMPOSER_HINTS: ReadonlySet<string> = new Set([
  "Type @ to search and insert workspace file paths",
  "Start a message with ! to run a shell command yourself",
  "Paste an image with Ctrl+V — file paths and URLs work too",
  "Press Alt+V to dictate instead of typing",
  "Tab queues or steers while a run is active",
  "Press ? on an empty composer to see keyboard shortcuts",
  "Press Ctrl+O to expand collapsed tool output",
  "Ask to monitor a running build or log and get pinged on changes",
  "Ask to 'use a workflow' to fan out parallel agents on big tasks",
  "Say 'use a workflow' to fan out agents on big tasks",
  "/side asks a quick question without touching this thread",
  "/fork branches the conversation from the latest point",
  "/goal pins a session objective with a progress bar",
  "/resume reopens a past session (--last for the latest)",
  "/agent opens the subagent command center",
  "/tasks shows workflows, subagents and terminals in one place",
  "/loop 10m <prompt> schedules a recurring prompt",
  "Ctrl+B sends the selected task to the background queue",
  "/skills browses ready-made skills for repeatable procedures",
  "/plugins marketplace installs new commands and skills",
  "/effort adjusts reasoning depth vs speed",
  "/usage shows this session's token usage",
  "/export saves the conversation to a text file",
]);

export type MusePlaceholderDebugRec = { text: string; sgr: string };
export type MusePlaceholderDebug = {
  log: (rec: MusePlaceholderDebugRec) => void;
  logged: Set<string>;
};

function logFaintPlaceholderOnce(debug: MusePlaceholderDebug | undefined, text: string, sgr: string): void {
  if (!debug) return;
  const key = `${text}\0${sgr}`;
  if (debug.logged.has(key)) return;
  debug.logged.add(key);
  try {
    debug.log({ text, sgr });
  } catch { /* Detector must not throw. */ }
}

/** Visible characters of `raw` paired with whether SGR 2 (faint) is on. */
function faintMap(raw: string): Array<{ ch: string; faint: boolean }> {
  const out: Array<{ ch: string; faint: boolean }> = [];
  let faint = false;
  const re = /\x1b\[([0-9;:]*)m/g;
  let last = 0;
  for (const m of raw.matchAll(re)) {
    for (const ch of raw.slice(last, m.index)) out.push({ ch, faint });
    const parts = m[1]!.split(";");
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i]!;
      const c = part === "" ? 0 : Number(part.split(":")[0]);
      if (c === 0 || c === 22) faint = false;
      else if (c === 2) faint = true;
      else if ((c === 38 || c === 48 || c === 58) && !part.includes(":")) {
        // 38;2;r;g;b (truecolour) must not be read as faint (SGR 2).
        if (parts[i + 1] === "5") i += 2;
        else if (parts[i + 1] === "2") i += 4;
      }
    }
    last = m.index! + m[0].length;
  }
  for (const ch of raw.slice(last)) out.push({ ch, faint });
  return out;
}

/**
 * True when the live box's visible text (after `❯` / two-space continuation)
 * is entirely faint. An empty box is not faint — it is already empty. Without
 * SGR (production `capture-pane -p`) this is always false.
 */
function museComposerTextAllFaint(rawBoxRows: readonly string[]): boolean {
  const chars: Array<{ ch: string; faint: boolean }> = [];
  for (let i = 0; i < rawBoxRows.length; i++) {
    const mapped = faintMap(rawBoxRows[i]!);
    let j = 0;
    if (i === 0) {
      while (j < mapped.length && mapped[j]!.ch !== "❯") j++;
      if (j < mapped.length) j++;
      if (j < mapped.length && mapped[j]!.ch === " ") j++;
    } else {
      while (j < 2 && j < mapped.length && mapped[j]!.ch === " ") j++;
    }
    chars.push(...mapped.slice(j));
  }
  const significant = chars.filter(c => c.ch.trim() !== "");
  return significant.length > 0 && significant.every(c => c.faint);
}

function museComposerIsPlaceholder(
  textRows: readonly string[],
  rawBoxRows: readonly string[],
  width: number,
  debug?: MusePlaceholderDebug,
): boolean {
  if (textRows.length === 0 || textRows.every(r => r === "")) return false;
  let catalog = false;
  for (const hint of MUSE_EMPTY_COMPOSER_HINTS) {
    if (museDraftShows(textRows, width, hint)) {
      catalog = true;
      break;
    }
  }
  const faint = museComposerTextAllFaint(rawBoxRows);
  if (faint) {
    logFaintPlaceholderOnce(debug, textRows.join("\n"), rawBoxRows.join("\n"));
    return true;
  }
  return catalog;
}

/**
 * True when every row after the bottom separator is muse's status bar: its
 * first row in the bar's grammar, the rest a wrapped continuation of it. A
 * picker, a dialog, a busy line or a second separator there means the box above
 * is not the live input (#829 review: a chooser under an old box).
 *
 * #1717: a terminals panel may sit between the separator and the bar (a
 * `· ↓ to select` header plus `running` task rows). It is stripped first and
 * each of its rows must match the panel grammar — a header with no task row,
 * or any other shape, still fails closed.
 */
function museStatusFooter(rows: readonly string[], bottomSeparator: number, busy: RegExp): boolean {
  let status = rows.slice(bottomSeparator + 1);
  if (status.length === 0) return false;
  if (MUSE_TERMINALS_HEADER.test(status[0])) {
    let end = 1;
    while (end < status.length && MUSE_TERMINAL_TASK_ROW.test(status[end])) end++;
    if (end === 1) return false;
    const panel = status.slice(0, end);
    if (!panel.every(row => !MUSE_SEPARATOR.test(row.trim()) && !busy.test(row) && !MUSE_DIALOG_CHROME.test(row))) return false;
    status = status.slice(end);
    if (status.length === 0) return false;
  }
  if (!isMuseStatusBar(status[0]!)) return false;
  if (!status.every(row => /^\s+\S/.test(row) && !MUSE_SEPARATOR.test(row.trim()) && !busy.test(row) && !MUSE_DIALOG_CHROME.test(row))) return false;
  // A wrapped cwd continues as path text; a numbered option list or a
  // selection cursor under the bar is a picker, not the bar.
  return !status.slice(1).some(row => /^\s*[>❯›]?\s*\d+[.)]?\s+\S/.test(row) || /^\s*[>›]/.test(row));
}

/**
 * The structural core of the idle proof, shared with the quit-menu matcher
 * (#1730 P2-1): true when the CURRENT screen — anchored to the bottom
 * separator — shows the live, empty input box. A transcript quoting an older
 * screen above never satisfies it.
 */
function museFreeComposerLayout(rows: readonly string[], busyPattern: RegExp): boolean {
  // A held approval can share the screen with an empty composer.
  const dialogChrome = MUSE_DIALOG_CHROME;
  const stripped = rows.map(stripSgr);
  // Everything after the bottom separator must be the status bar (#1717:
  // optionally a terminals panel first).
  const bottomSeparator = museBottomSeparator(stripped);
  if (bottomSeparator < 2) return false;
  if (!museStatusFooter(stripped, bottomSeparator, busyPattern)) return false;
  // Directly above it, the EMPTY live prompt. A 1.4.12 empty-composer hint
  // is empty (#2520); any other `❯` text is a draft and never proves idle.
  const draft = museInputBox(rows.join("\n"), busyPattern);
  if (draft === null || draft.rows.length > 0) return false;
  let prompt = -1;
  for (let i = bottomSeparator - 1; i >= 1; i--) {
    if (MUSE_SEPARATOR.test(stripped[i]!)) break;
    if (/^❯(?:\s|$)/.test(stripped[i]!)) { prompt = i; break; }
  }
  if (prompt < 1) return false;
  const topSeparator = prompt - 1;
  if (!MUSE_SEPARATOR.test(stripped[topSeparator]!)) return false;
  // No busy indicator and no dialog just above the input box. The working
  // line (`◇ Thinking (2s · esc to interrupt)`) sits immediately above the
  // top separator; check 8 rows up to be safe.
  const above = stripped.slice(Math.max(0, topSeparator - 8), topSeparator);
  if (above.some(r => busyPattern.test(r) || dialogChrome.test(r))) return false;
  // Arrow-key pickers (`/model`) are refused by their component chrome
  // above, not by guessing from answer text that happens to list model ids.
  // A `›` selection cursor is refused too; `❯` is not a cursor here — muse
  // echoes submitted messages with it.
  if (above.some(r => /^\s*›\s+\S/.test(r))) return false;
  // M-4287: a live structured question above the box owns the keys: the empty box under it is not idle.
  // The host confirmation key can vary. A live host menu still owns Enter even without the old Esc hint.
  return museHostTrustRows(stripped) === null && museQuestionScreen(rows.join("\n")) === null;
}

/**
 * Nearest bottom separator, with the #1717 panel extension: the plain search
 * stays capped at MUSE_MAX_STATUS_ROWS (a 5-row wrapped bar still fails
 * closed, #958); a deeper separator is accepted only when the row right
 * after it is the terminals-panel header. Nearest-first, so a stale
 * separator in scrollback can never win over the live one.
 */
function museBottomSeparator(rows: readonly string[]): number {
  for (let i = rows.length - 2; i >= Math.max(0, rows.length - 1 - MUSE_MAX_STATUS_ROWS); i--) {
    if (MUSE_SEPARATOR.test(rows[i])) return i;
  }
  for (let i = Math.max(0, rows.length - 1 - MUSE_MAX_STATUS_ROWS) - 1; i >= Math.max(0, rows.length - 1 - MUSE_MAX_PANEL_DEPTH); i--) {
    if (MUSE_SEPARATOR.test(rows[i])) {
      return MUSE_TERMINALS_HEADER.test(rows[i + 1] ?? "") ? i : -1;
    }
  }
  return -1;
}

/**
 * #1717: true when the pane shows muse's terminals panel with at least one
 * running task — the "local work still active" state. Anchored to the last
 * separator, where the live panel sits under the input box: a transcript
 * quoting an old panel above a separator never counts. The idle proof checks
 * the same shape positionally via museStatusFooter; this boolean feeds the
 * pause gate below.
 */
export function museBackgroundWorkActive(pane: string): boolean {
  const rows = pane.replace(/\r/g, "").split("\n");
  while (rows.length && !rows[rows.length - 1].trim()) rows.pop();
  let sep = -1;
  for (let i = rows.length - 1; i >= 0; i--) {
    if (MUSE_SEPARATOR.test(rows[i])) { sep = i; break; }
  }
  if (sep < 0) return false;
  const after = rows.slice(sep + 1);
  return after.length > 1 && MUSE_TERMINALS_HEADER.test(after[0]) && MUSE_TERMINAL_TASK_ROW.test(after[1]);
}

/**
 * The rows of muse's live input box, or null when the bottom of the pane is not
 * muse's layout (#829). The box is the LAST thing above the status bar:
 *
 *   ─────────────────────────────            separator
 *   ❯ [user:… ] first row of the text        `❯ ` then the text
 *     second row                             continuation rows, two-space indent
 *   ─────────────────────────────            separator
 *     model · effort · cwd · …               status bar (a long cwd may wrap)
 *
 * Captured live on muse 1.4.2 (tests/fixtures/muse-input-829/). A `❯` row above
 * an echoed turn in the transcript is never read: the box must end at the
 * separator directly above the status bar. Muse 1.4.12 may paint a faint
 * rotating hint in an empty box (#2520); that is empty, not a draft.
 */
export function museInputBox(pane: string, busy: RegExp = MUSE_BUSY, debug?: MusePlaceholderDebug): InputDraft | null {
  return museLiveBox(pane, busy, debug)?.draft ?? null;
}

/** museInputBox with where it sits: the stripped rows and the index of the box's top separator (M-4323). */
function museLiveBox(pane: string, busy: RegExp, debug?: MusePlaceholderDebug): { draft: InputDraft; rows: string[]; top: number } | null {
  const rawRows = pane.replace(/\r/g, "").split("\n");
  while (rawRows.length && !stripSgr(rawRows[rawRows.length - 1]!).trim()) rawRows.pop();
  const rows = rawRows.map(stripSgr);
  const bottom = museBottomSeparator(rows);
  if (bottom < 2 || !museStatusFooter(rows, bottom, busy)) return null;
  for (let top = bottom - 1, n = 0; top >= 1 && n < MUSE_MAX_INPUT_ROWS; top--, n++) {
    const row = rows[top];
    if (MUSE_SEPARATOR.test(row)) return null;
    if (/^❯(?:\s|$)/.test(row)) {
      if (!MUSE_SEPARATOR.test(rows[top - 1]!)) return null;
      const box = rows.slice(top, bottom);
      const rawBox = rawRows.slice(top, bottom);
      if (!box.slice(1).every(r => r === "" || /^ {2}/.test(r))) return null;
      // Only the ASCII spaces muse pads rows with are dropped; any other
      // character on screen, Unicode spaces included, is part of the draft.
      const text = [box[0]!.replace(/^❯ ?/, "").replace(/ +$/, ""), ...box.slice(1).map(r => r.slice(2).replace(/ +$/, ""))];
      // The separators span the pane: that is the width the box was wrapped to.
      const width = rows[bottom]!.trimEnd().length;
      if (text.every(r => r === "") || museComposerIsPlaceholder(text, rawBox, width, debug)) return { draft: { rows: [], width }, rows, top: top - 1 };
      return { draft: { rows: text, width }, rows, top: top - 1 };
    }
  }
  return null;
}

/**
 * M-4323: muse's queue of input submitted while a run is active, drawn directly above the live box's top separator
 * (live 1.4.28, tests/fixtures/muse-1.4.28-queue/):
 *
 *   ◆ Queued input · ↑ to edit · esc to send now
 *   ├ [agend-delivery-id:…] [from:…] the first entry, its lines joined by spaces
 *   │ and wrapped at the pane width
 *   └ [Pasted Content 1366 chars]                 the last entry (a long paste stays collapsed)
 *
 * Muse takes the queue into the running run at its next model step ("steering the running turn" in the status bar),
 * not at the run's end.
 *
 * Three answers, kept apart from whether the box itself reads (#5068 review):
 *  - known, 0 entries: the row right above the separator is no queue row (muse leaves a blank row there) — no queue;
 *  - known, N entries: exactly a header, then `├` entries continued by `│ ` rows, then one `└` entry continued by
 *    two-space rows, ending at the separator; `last` is that `└` entry's text;
 *  - unknown: queue-shaped rows run off the top of the screen (a queue too tall to show its header), queue-shaped rows
 *    with no header over them, or a header over rows that are not exactly that block. An unknown count never proves
 *    anything.
 */
export interface MuseQueue { known: boolean; entries: number; last: string | null; markers: string[] }
function museQueue(rows: readonly string[], top: number): MuseQueue {
  const unknown: MuseQueue = { known: false, entries: 0, last: null, markers: [] };
  let header = -1;
  for (let i = top - 1; ; i--) {
    if (i < 0 || top - i > MUSE_MAX_INPUT_ROWS) return unknown;           // clipped: the header is off the screen
    if (MUSE_QUEUE_HEADER.test(rows[i]!)) { header = i; break; }
    // A row that is no queue row, reached before any header: no queue when it is the row right above the separator
    // (muse leaves a blank row there); queue-shaped rows under it with no header over them are not a block muse draws,
    // and may be a queue whose header did not paint — unknown, never "no queue".
    if (!/^(?:[├└│] | {2})\S/.test(rows[i]!)) return i === top - 1 ? { known: true, entries: 0, last: null, markers: [] } : unknown;
  }
  let entries = 0, last = false, open = false, lastFrom = -1;
  const markers: string[] = [];
  for (let k = header + 1; k < top; k++) {
    const row = rows[k]!;
    if (/^├ \S/.test(row) && !last) { entries++; open = true; markers.push(...museEntryMarker(row)); continue; }
    if (/^└ \S/.test(row) && !last) { entries++; last = true; open = true; lastFrom = k; markers.push(...museEntryMarker(row)); continue; }
    if (open && (last ? /^ {2}\S/ : /^│ \S/).test(row)) continue;
    return unknown;
  }
  if (!last) return unknown;
  return { known: true, entries, last: rows.slice(lastFrom, top).map(r => r.slice(2).trimEnd()).join(" "), markers };
}
const MUSE_ENTRY_MARKER = /^[├└] (\[(?:agend-(?:delivery|human)-id|hid):[^\]\s]+\])(?: |$)/;
function museEntryMarker(row: string): string[] {
  const m = MUSE_ENTRY_MARKER.exec(row);
  return m ? [m[1]!] : [];
}

/**
 * M-4323: muse's live box as the daemon's structural reader (CliBackend.readInputRow), like Claude Code's (#1200): the
 * typed text, the collapsed pastes in it, and the queue right above it (queueKnown false: a queue may be there that
 * cannot be counted). null when the bottom of the screen is not muse's layout. A collapsed paste stays in `text` as
 * muse draws it (`[Pasted Content N chars]`, N = the paste's code points) and is counted too.
 */
export function readMuseInputBox(pane: string, busy: RegExp = MUSE_BUSY, debug?: MusePlaceholderDebug): InputBox | null {
  const box = museLiveBox(pane, busy, debug);
  if (!box) return null;
  const text = box.draft.rows.join("\n");
  const queue = museQueue(box.rows, box.top);
  return {
    text,
    collapsedPastes: text.match(MUSE_COLLAPSED_PASTE)?.length ?? 0,
    queueKnown: queue.known,
    ...(queue.known && queue.entries > 0 ? { queued: true, queuedEntries: queue.entries, lastQueuedEntry: queue.last! } : {}),
  };
}

/**
 * #5068: `shown` (the box's text, or a queue entry) is exactly `pasted` as muse draws it: the same characters with every
 * run of whitespace (line breaks, wrapping, the queue's joined lines) set aside. Never the collapsed label muse gives a
 * long paste (`[Pasted Content N chars]`): that is a length, which another paste of the same size shares — such a paste
 * is not handed into a busy queue at all (museShowsWhole).
 */
export function museShowsPaste(pasted: string, shown: string): boolean {
  const flat = (value: string) => value.replace(/\s+/g, "");
  return flat(shown) !== "" && flat(shown) === flat(pasted);
}

/**
 * #5068: muse 1.4.28 draws a paste whole up to at least 919 code points over 29 lines and collapses one of 1,366
 * (tests/fixtures/muse-1.4.28-queue/mock-edge-two-sizes-wide-draft.log). Only what was measured whole counts as whole.
 */
export const MUSE_WHOLE_PASTE_MAX_CODE_POINTS = 919;
export const MUSE_WHOLE_PASTE_MAX_LINES = 29;
export function museShowsWhole(text: string): boolean {
  return [...text].length <= MUSE_WHOLE_PASTE_MAX_CODE_POINTS && text.split("\n").length <= MUSE_WHOLE_PASTE_MAX_LINES;
}

/** M-4323: the `[agend-delivery-id:…]` markers that open muse's queue entries, on a queue that reads (CliBackend.readTakenMarkers). */
export function readMuseTakenMarkers(pane: string, busy: RegExp = MUSE_BUSY): string[] {
  const box = museLiveBox(pane, busy);
  return box ? museQueue(box.rows, box.top).markers : [];
}

/**
 * True only when `rows` are exactly how muse 1.4.2 draws `text` in a box
 * `width` columns wide (#829 review). Captured live at 80 columns
 * (tests/fixtures/muse-input-829/wrap-*):
 *  - a hard newline starts a new row; an empty line is an empty row;
 *  - a line too long for the row wraps at a space — every space at the break
 *    is dropped — when the next word does not fit in `width - 4` columns;
 *  - a word longer than that is cut at exactly `width - 3` columns;
 *  - trailing ASCII spaces are not drawn (any other trailing character is).
 * Whitespace is never compared loosely: `/tmp/foo bar` is not `/tmp/foobar`.
 * A wrap is only judged for printable ASCII, whose width is its length;
 * anything else must fit on one row as is. A collapsed `[Pasted Content N
 * chars]` hides its content, so it never matches.
 */
export function museDraftShows(rows: readonly string[], width: number, text: string): boolean {
  const full = width - 3;
  let i = 0;
  for (const line of text.replace(/\r/g, "").split("\n").map(l => l.replace(/ +$/, ""))) {
    let rest = line;
    for (;;) {
      const row = rows[i];
      if (row === undefined) return false;
      i++;
      if (rest === "") {
        if (row !== "") return false;
        break;
      }
      if (row === "" || !rest.startsWith(row)) return false;
      rest = rest.slice(row.length);
      if (rest === "") break;
      // The line continues on the next row: muse must have wrapped it here.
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
  return i === rows.length;
}

/**
 * muse's logged-out menu (1.4.3): the two choices, then the key hint, as the last rows of the pane, with any cursor
 * glyph allowed in front of a choice.
 */
export function museLoginScreenActive(pane: string): boolean {
  const rows = pane.replace(/\r/g, "").split("\n").map(row => row.replace(/\s+$/, "")).filter(row => row.trim() !== "");
  if (rows.length < 3) return false;
  const [browser, apiKey, hint] = rows.slice(-3) as [string, string, string];
  const choice = (row: string, label: string) => new RegExp(`^[ \\t]*(?:[❯›>▸][ \\t]*)?${label}\\b`).test(row);
  return choice(browser, "Log in with browser") && choice(apiKey, "Set an API key") && /to select\b.*\bEsc to quit$/.test(hint);
}

/**
 * The logged-out menu as a dialog (#1328): 1.4.3 paints "Log in with browser · Enter to choose" / "Set an API key" /
 * "↓↑ to select · Esc to quit". The older login wording matches none of it, and the ready pattern (`Muse Code \d`)
 * matched the header, so a logged-out muse passed as ready. Held — a human has to log in — with deliveries blocked,
 * in the startup scan and at runtime; the parked-dialog report tells them. Bottom-anchored (museLoginScreenActive).
 */
const MUSE_LOGIN_MENU: RuntimeDialog = {
  pattern: /Log in with browser|Set an API key/,
  isActive: museLoginScreenActive,
  keys: [],
  holdOnly: true,
  blocksDelivery: true,
  inputBlocked: true,
  description: "Muse login menu — waiting for a human to log in (never answered)",
};

/**
 * #1716: `/quit` while a background task runs is answered with a confirmation
 * instead of an exit (live 1.4.6,
 * tests/fixtures/muse-1.4.6/prod-quit-with-local-work.pane.txt):
 *   ❯
 *     Local work is still active
 *     The following will stop when you exit:
 *     background task · tool.bash
 *     ❯ 1. Exit anyway
 *       2. Stay
 *     Enter to confirm · Esc to cancel
 *   ──────────
 *   main · ↓ to select
 *   └ ◇ Wait in the background  running   15s
 *     mock-model · high · ~/work · Launch overrides
 * Unlike Claude's prompt this menu is NOT bottom-anchored — the terminals
 * panel sits under it — so the match is anchored to the hint row instead:
 * the header must be within 12 rows above it with both options in between.
 * Enter would take the selected option ("Exit anyway"), so like #1217 this is
 * recognised whole and never answered here: the stop flow cancels it.
 */
/**
 * #1715: with `skip_permissions: false` muse asks before running a command
 * needing approval (live 1.4.6,
 * tests/fixtures/muse-1.4.6/approval-escalated.pane.txt and
 * approval-untrusted-staged.pane.txt):
 *   Would you like to run the following command?
 *     $ echo perm-check
 *   › 1. Yes, proceed (y)
 *     2. No, and tell Muse Code what to do differently (esc)
 *   Change approval defaults in /permissions
 * `--approval-mode untrusted` (new in 1.4.6) stages the command first
 * (`Stage 1/1`, `Current argv: [...]`) and offers three options (allow once /
 * always allow in this workspace / abort). 1.4.4 shows the same prompt with a
 * `›` marker and no footer line. Enter would take the preselected allow
 * option, so like #1716 this is recognised whole and never answered here.
 * 1.4.7 draws the selection cursor as `⟩` on this prompt and on the #1716
 * quit menu (tests/fixtures/muse-1.4.7); the other rows of those blocks are
 * unchanged. 1.4.15 (#3588) offers a third option on the escalated prompt —
 * `2. Always allow outside the sandbox in this workspace: <cmd> (p)` — before
 * No, which moves to `3.`; that shape is recognised too.
 */
// 1.4.24 to 1.5.1 first draw it for a moment under "Approval request · keys active in a moment": the same request (M-5301).
export const MUSE_APPROVAL_PROMPT = /^[ \t]*(?:Would you like to run the following command\?|Approval request · keys active in a moment)[ \t]*$/m;
const MUSE_APPROVAL_STAGE = /^[ \t]*Stage \d+\/\d+[ \t]*$/;
const MUSE_APPROVAL_ARGV = /^[ \t]*Current argv: \[.*\][ \t]*$/;
const MUSE_APPROVAL_OPT = /^[ \t]*[❯›⟩]?[ \t]*\d\.[ \t]+/;
const MUSE_APPROVAL_FOOTER = /^[ \t]*Change approval defaults in \/permissions[ \t]*$/;
/**
 * #1715: which request the approval prompt is showing — its `$ command` row.
 * Stable across the `Calling tools (Ns)` timer redraws, so the episode can
 * confirm; a whole-pane hash never would. Derived from the SAME selected
 * block as the predicate (#1715 r2): a scrollback quote's command must never
 * become the current request's identity.
 */
export function museApprovalRequestIdentity(pane: string): string | null {
  const s = museApprovalScreen(pane);
  if (s === null) return null;
  return museApprovalBlock(s.screen, s.top, s.bottom)?.command ?? null;
}
/**
 * #1715 r2: the selected live approval block — its header row index and `$`
 * command text. Headers are tried newest-first inside the live input block so
 * a scrollback quote never shadows the current prompt, and the identity comes
 * from the SAME block the predicate accepts (never a separate global search).
 */
function museApprovalBlock(screen: string[], top: number, bottom: number): { head: number; command: string } | null {
  const window: Array<{ row: string; index: number }> = [];
  for (let i = bottom - 1; i > top; i--) {
    if (screen[i].trim()) window.unshift({ row: screen[i], index: i });
  }
  for (let h = window.length - 1; h >= 0; h--) {
    if (!MUSE_APPROVAL_PROMPT.test(window[h].row)) continue;
    let k = h + 1;
    const commandRow = k < window.length ? window[k].row : "";
    const command = /^[ \t]*\$ (.+?)[ \t]*$/.exec(commandRow)?.[1]?.trim();
    if (!command) continue;
    k++;
    if (k < window.length && MUSE_APPROVAL_STAGE.test(window[k].row)) k++;
    if (k < window.length && MUSE_APPROVAL_ARGV.test(window[k].row)) k++;
    const last = window[window.length - 1]?.row;
    const options = (last !== undefined && MUSE_APPROVAL_FOOTER.test(last) ? window.slice(k, -1) : window.slice(k))
      .map(entry => entry.row);
    if (options.length !== 2 && options.length !== 3) continue;
    if (!options.every(row => MUSE_APPROVAL_OPT.test(row))) continue;
    const first = (options[0] ?? "").replace(/^[ \t]*[❯›⟩]?[ \t]*/, "");
    const second = options[1] ?? "";
    if (options.length === 2 && /^1\. Allow this stage once \(y\)[ \t]*$/.test(first)) {
      // M-5301: a stage with nothing to remember (1.5.1, `echo x >> .git/config`).
      if (!/^[ \t]*[❯›⟩]?[ \t]*2\. Abort the entire command \(esc\)[ \t]*$/.test(second)) continue;
    } else if (options.length === 2) {
      if (!/^1\. Yes, proceed \(y\)[ \t]*$/.test(first)) continue;
      if (!/^[ \t]*[❯›⟩]?[ \t]*2\. No, and tell Muse Code what to do differently \(esc\)[ \t]*$/.test(second)) continue;
    } else if (/^1\. Yes, proceed \(y\)[ \t]*$/.test(first)) {
      // #3588: 1.4.15's escalated prompt (tests/fixtures/muse-1.4.15/approval-escalated.pane.txt) adds an "always allow
      // outside the sandbox" option between Yes and No.
      if (!/^[ \t]*[❯›⟩]?[ \t]*2\. Always allow outside the sandbox in this workspace: .+ \(p\)[ \t]*$/.test(second)) continue;
      if (!/^[ \t]*[❯›⟩]?[ \t]*3\. No, and tell Muse Code what to do differently \(esc\)[ \t]*$/.test(options[2] ?? "")) continue;
    } else {
      if (!/^1\. Allow this stage once \(y\)[ \t]*$/.test(first)) continue;
      if (!/^[ \t]*[❯›⟩]?[ \t]*2\. Always allow in this workspace: .+ \(p\)[ \t]*$/.test(second)) continue;
      if (!/^[ \t]*[❯›⟩]?[ \t]*3\. Abort the entire command \(esc\)[ \t]*$/.test(options[2] ?? "")) continue;
    }
    return { head: window[h].index, command };
  }
  return null;
}

function museApprovalScreen(pane: string): { screen: string[]; top: number; bottom: number } | null {
  const screen = pane.replace(/\r/g, "").split("\n");
  while (screen.length && !screen[screen.length - 1].trim()) screen.pop();
  const bottom = museBottomSeparator(screen);
  if (bottom < 0) return null;
  // Same ownership as the quit menu (#1730 P2-1): the prompt must live in the
  // current input block, and a free composer means any prompt text is history.
  let top = -1;
  for (let i = bottom - 1; i >= 0; i--) {
    if (MUSE_SEPARATOR.test(screen[i])) { top = i; break; }
  }
  if (museFreeComposerLayout(screen, MUSE_BUSY)) return null;
  // #1715 r3: any readable composer means prompt text is a quote, not the
  // live block — the live approval panes carry no ❯ composer row at all
  // (inputDraft null), while a quoting draft does, even one starting with a
  // blank first row. A null draft (no readable box) carries nothing to judge,
  // so it still proceeds.
  if (museInputBox(pane, MUSE_BUSY) !== null) return null;
  return { screen, top, bottom };
}

/**
 * M-4822 (muse 1.5.1): the remote-host trust prompt of muse's `muse remote` relay, shown when a peer on another machine
 * messages a session here and that host is not trusted yet. From the 1.5.1 binary's strings (not rendered live: it
 * needs a relay and a signed-in account):
 *   Trust this host? Its messages will reach every app on this machine.
 *   Compare the host id with the "this host" line of `muse remote hosts trusted` on that machine.
 *   1. Allow once
 *   2. Reject
 *   Enter to confirm · Esc to reject
 * "Allow once" is preselected, so a delivery's Enter would trust the host. Held, never answered: a person decides.
 * Holding is the safe direction, so it counts as live anywhere in the current input block (or, with no separator, in
 * the last screenful), with or without a composer drawn beside it.
 */
export const MUSE_HOST_TRUST_PROMPT = /^[ \t]*Trust this host\? Its messages will reach/m;
// 1.5.4 stores the reject key separately. Match the fixed words with or without a key during redraw.
// Keep the old Esc fragment for wrapped footers. Both signs require the host question above them.
const MUSE_HOST_TRUST_SIGN = /^[ \t]*Enter to confirm ·[ \t]+(?:\S+[ \t]+)?to reject[ \t]*$|Esc to reject|^[ \t]*[❯›⟩>]?[ \t]*1[.)]?[ \t]+Allow once\b/;
function museHostTrustBlock(pane: string): string[] | null {
  const screen = stripSgr(pane).replace(/\r/g, "").split("\n");
  while (screen.length && !screen[screen.length - 1].trim()) screen.pop();
  return museHostTrustRows(screen);
}
function museHostTrustRows(screen: readonly string[]): string[] | null {
  const bottom = museBottomSeparator(screen);
  let rows: string[];
  if (bottom < 0) rows = screen.slice(-16);
  else {
    let top = -1;
    for (let i = bottom - 1; i >= 0; i--) if (MUSE_SEPARATOR.test(screen[i])) { top = i; break; }
    // The prompt may sit in the block above the bottom separator, just above the input box (10 rows, as the idle
    // proof's dialog check), or (drawn under the box) below it.
    // M-4836: with only one separator visible (top < 0), bound the scan to 16 rows above bottom (as when bottom < 0)
    // so quoted prompt text in old scrollback never holds deliveries.
    const start = top < 0 ? Math.max(0, bottom - 16) : Math.max(0, top - 10);
    rows = [...screen.slice(start, bottom), ...screen.slice(bottom + 1)];
  }
  const at = rows.findIndex(row => MUSE_HOST_TRUST_PROMPT.test(row));
  if (at < 0) return null;
  // The prompt runs to its last sign (the rejection footer or the "1. Allow once" row): no status bar after it.
  let end = -1;
  for (let i = rows.length - 1; i > at; i--) if (MUSE_HOST_TRUST_SIGN.test(rows[i]!)) { end = i; break; }
  return end < 0 ? null : rows.slice(at, end + 1);
}
export function museHostTrustActive(pane: string): boolean { return museHostTrustBlock(pane) !== null; }
/** Which request: the prompt's own rows (a host id line, if muse shows one, makes each host's request distinct). */
export function museHostTrustIdentity(pane: string): string | null {
  const rows = museHostTrustBlock(pane);
  return rows ? "host-trust:" + rows.map(row => row.trim()).filter(Boolean).join(" | ").slice(0, 400) : null;
}

export function museApprovalPromptActive(pane: string): boolean {
  const s = museApprovalScreen(pane);
  return s !== null && museApprovalBlock(s.screen, s.top, s.bottom) !== null;
}

export const MUSE_LOCAL_WORK_QUIT = /^[ \t]*Local work is still active[ \t]*$/m;
const MUSE_QUIT_HINT = /^[ \t]*Enter to confirm · Esc to cancel[ \t]*$/;
const MUSE_QUIT_OPT_1 = /^[ \t]*[❯›⟩]?[ \t]*1\.[ \t]+Exit anyway[ \t]*$/m;
const MUSE_QUIT_OPT_2 = /^[ \t]*[❯›⟩]?[ \t]*2\.[ \t]+Stay[ \t]*$/m;
export function museLocalWorkQuitActive(pane: string): boolean {
  const screen = pane.replace(/\r/g, "").split("\n");
  while (screen.length && !screen[screen.length - 1].trim()) screen.pop();
  const bottom = museBottomSeparator(screen);
  if (bottom < 0) return false;
  // #1730 P2-1 (refined): the menu must belong to the CURRENT input block —
  // between the bottom separator and the nearest separator above it. Menu
  // text quoted in an older screen is history even when the current composer
  // is busy with a draft, not just when it is free.
  let top = -1;
  for (let i = bottom - 1; i >= 0; i--) {
    if (MUSE_SEPARATOR.test(screen[i])) { top = i; break; }
  }
  // A free composer on the current screen means any menu text is history.
  if (museFreeComposerLayout(screen, MUSE_BUSY)) return false;
  // #1730 P2-1 r3: a populated ❯ line means any menu text is a quote, not the
  // live chrome. The menu only ever answers a submitted /quit, which clears
  // the box — the live capture's ❯ row is empty with the menu as chrome under
  // it — while every quoting draft (r2's "cancel me", r3a's hint-carrying
  // draft, r3b's menu-quoting draft) holds text on the ❯ line itself. A null
  // draft (no readable box) carries nothing to judge, so it still proceeds.
  // Residual: an empty ❯ followed by a verbatim menu paste is byte-identical
  // to the live chrome and cannot be separated here.
  const draft = museInputBox(pane, MUSE_BUSY);
  if (draft !== null && draft.rows.length > 0 && draft.rows[0].trim() !== "") return false;
  // Candidates newest-first, so a stale quote above never shadows the live
  // block below (or passes as live itself).
  for (let h = screen.length - 1; h >= 0; h--) {
    if (!MUSE_QUIT_HINT.test(screen[h])) continue;
    if (!(h > top && h < bottom)) continue;
    // The block above, skipping padding blanks (the same 12-non-blank
    // window as before — the live menu fits in 9), with screen indices so the
    // WHOLE block is fenced to the live input box, not just the hint: the
    // backward scan must not borrow the header or options from above top.
    const window: Array<{ row: string; index: number }> = [];
    for (let i = h - 1; i >= 0 && window.length < 12; i--) {
      if (screen[i].trim()) window.unshift({ row: screen[i], index: i });
    }
    if (window.length < 4) continue;
    // #1730 P2-1 r4: headers newest-first, eligible only — a scrollback header
    // above top must not shadow the live header inside the box. The first
    // (oldest) match can sit above top while the current menu is intact below.
    for (let head = window.length - 1; head >= 0; head--) {
      if (!MUSE_LOCAL_WORK_QUIT.test(window[head].row)) continue;
      if (window[head].index <= top) continue;
      const block = window.slice(head).map(entry => entry.row).join("\n");
      if (!MUSE_QUIT_OPT_1.test(block) || !MUSE_QUIT_OPT_2.test(block)) continue;
      return true;
    }
  }
  return false;
}

/**
 * M-4287: the running row of muse's structured question (`request_user_input`): `◇ Request user input Scope — running
 * (2s)`, its spinner glyph rotating; the question headers are comma-joined. Once answered the row is replaced by
 * `Structured user input answered — …` / `… clarified: …`, and an interrupted one by `Questions 0/1 answered`.
 */
const MUSE_QUESTION_RUNNING = /^[◇◆◈♦◊] Request user input \S.* — running \(\d+(?:\.\d+)?[hms](?: ?\d+(?:\.\d+)?[hms])*\)\s*$/;
/** A running row's start: muse cuts long headers with `…` on one row, but a row split over two is joined (#5017 review). */
const MUSE_QUESTION_RUNNING_START = /^[◇◆◈♦◊] Request user input /;
/** The runtime dialog's pre-filter (museQuestionActive decides). */
export const MUSE_QUESTION_PATTERN = /Enter to (?:select|toggle) · |Review answers before submit · /;
/** The question page's key hints, its rows joined (a narrow pane wraps them): single or multiple choice. */
const MUSE_QUESTION_FOOTER = /^Enter to (?:select|toggle) · .* · Esc to interrupt$/;
const MUSE_QUESTION_SINGLE_FOOTER = "Enter to select · ↑/↓ to move · Tab for an optional note · Esc to interrupt";
/** The review page, after the last of several questions: its hints are its first row; its last row is Interrupt turn. */
const MUSE_QUESTION_REVIEW = /^Review answers before submit · Enter to edit or submit · ↑\/↓ to move · Esc to go back$/;
const MUSE_QUESTION_REVIEW_LAST = /^ {2}[⟩ ] Interrupt turn\s*$/;
/**
 * The row every question page has: muse's own "None of the above" with its hint in its own column — two or more ASCII
 * spaces after the label, or (narrow) the hint on the next row, deeper. A reply quoting the dialog cannot draw that
 * column: markdown collapses the spaces (tests/fixtures/muse-1.4.28/transcript-quote) and a code block indents every
 * row (transcript-fence). This is the question's provenance, not the running row: a short pane may clip the top.
 */
const MUSE_QUESTION_NONE_WIDE = /^ {2}[⟩ ] \d+\. (?:\[[ x]\] )?None of the above {2,}Optionally\b/;
const MUSE_QUESTION_NONE_NARROW = /^ {2}[⟩ ] \d+\. (?:\[[ x]\] )?None of the above\s*$/;
const MUSE_QUESTION_NONE_HINT_ROW = /^ {5,}Optionally\b/;
/** No question page is taller than this (three questions' worth of wrapped rows plus a preview box). */
const MUSE_QUESTION_MAX_ROWS = 80;

interface MuseQuestionScreen {
  /** The rows from the running row (or the top of the pane, when a short pane clipped it) to the key hints. */
  rows: string[];
  /** The running row (a split one joined), or null when it is not on screen. */
  running: string | null;
  /** How many rows of `rows` the running row takes (0, 1 or 2). */
  runningRows: number;
  /** The key hints, their rows joined; "" on the review page. */
  footer: string;
  width: number;
}

/**
 * M-4287: the live question above muse's live composer, or null. The composer stays empty while a question is shown
 * (keys go to the question), so the bottom of the pane must be the input box and the status bar, and directly above the
 * box the question's key hints (or the review page); above them, within the same block (no separator, no echoed `❯`
 * prompt), muse's own None-of-the-above row in its column. The running row is read when it is on screen.
 */
function museQuestionScreen(pane: string): MuseQuestionScreen | null {
  if (pane.length > 256_000) return null;
  const screen = pane.replace(/\r/g, "").split("\n").map(stripSgr);
  while (screen.length && !screen[screen.length - 1]!.trim()) screen.pop();
  // The live box over the status bar — or, in a short pane, where muse drops the status bar
  // (tests/fixtures/muse-1.4.28/question-short-*), the bare box as the pane's last three rows.
  const last = screen.length - 1;
  const bare = last >= 2 && MUSE_SEPARATOR.test(screen[last]!) && /^❯\s*$/.test(screen[last - 1]!) && MUSE_SEPARATOR.test(screen[last - 2]!);
  if (!bare && museInputBox(screen.join("\n"), MUSE_BUSY) === null) return null;
  const bottom = bare ? last : museBottomSeparator(screen);
  let prompt = -1;
  for (let i = bottom - 1; i >= 1; i--) {
    if (MUSE_SEPARATOR.test(screen[i]!)) return null;
    if (/^❯(?:\s|$)/.test(screen[i]!)) { prompt = i; break; }
  }
  const top = prompt - 1;
  if (prompt < 1 || !MUSE_SEPARATOR.test(screen[top]!)) return null;
  // The block above the box: up to the running row, or the top of the pane; a separator or an echoed prompt first
  // means what is there is history.
  // The running row is read when it is there (one row, or one split over two); without it — clipped by a short pane,
  // or a shape not seen yet — the block runs from the echoed prompt or the top, and the None row decides alone.
  let start = -1, running: string | null = null, runningRows = 0;
  for (let i = top - 1, n = 0; n < MUSE_QUESTION_MAX_ROWS; i--, n++) {
    if (i < 0) { start = 0; break; }
    const row = screen[i]!;
    if (MUSE_SEPARATOR.test(row) || /^❯(?:\s|$)/.test(row)) { start = i + 1; break; }
    if (!MUSE_QUESTION_RUNNING_START.test(row)) continue;
    const two = `${row.trimEnd()} ${(screen[i + 1] ?? "").trim()}`;
    if (MUSE_QUESTION_RUNNING.test(row)) { start = i; running = row; runningRows = 1; break; }
    if (i + 1 < top && MUSE_QUESTION_RUNNING.test(two)) { start = i; running = two; runningRows = 2; break; }
  }
  if (start < 0 || start >= top) return null;
  const rows = screen.slice(start, top);
  while (rows.length && !rows[rows.length - 1]!.trim()) rows.pop();
  const width = screen[top]!.trimEnd().length;
  const filled = rows.map((row, index) => ({ row, index })).filter(entry => entry.row.trim());
  // The review page: its hints first under the running row (wrapped over up to three rows, joined), Interrupt turn
  // last. It has no None row, so it needs the running row.
  if (running !== null && filled.length >= 3 && MUSE_QUESTION_REVIEW_LAST.test(filled[filled.length - 1]!.row)) {
    const first = runningRows;
    for (let k = 1; k <= 3 && first + k < filled.length; k++) {
      const hints = filled.slice(first, first + k);
      if (!hints.every(entry => /^ {2}\S/.test(entry.row))) break;
      if (MUSE_QUESTION_REVIEW.test(hints.map(entry => entry.row.trim()).join(" "))) return { rows, running, runningRows, footer: "", width };
    }
  }
  // The key hints: the last one to three filled rows, each at the page's indent, joined.
  for (let k = 1; k <= 3 && k < filled.length; k++) {
    const tail = filled.slice(-k);
    if (!tail.every(entry => /^ {2}\S/.test(entry.row))) break;
    const footer = tail.map(entry => entry.row.trim()).join(" ");
    if (!MUSE_QUESTION_FOOTER.test(footer)) continue;
    const above = rows.slice(0, tail[0]!.index);
    const none = above.some((row, i) => MUSE_QUESTION_NONE_WIDE.test(row)
      || (MUSE_QUESTION_NONE_NARROW.test(row) && MUSE_QUESTION_NONE_HINT_ROW.test(above[i + 1] ?? "")));
    return none ? { rows: [...above], running, runningRows, footer, width } : null;
  }
  return null;
}

/**
 * M-4287: muse is asking the agent's structured question. On 1.4.25 and 1.4.28 alike, a delivery's Enter picks the
 * option under the cursor and the delivered text is lost (tests/fixtures/muse-1.4.28/question-delivered*), so every
 * page of it — one or several questions, single or multiple choice, review, a note, Clarify, a preview, a short or
 * narrow pane — holds.
 */
export function museQuestionActive(pane: string): boolean {
  return museQuestionScreen(pane) !== null;
}

/** M-4287: the held question's identity: the card's when it is one, else its running row's headers (no timer). */
export function museQuestionIdentity(pane: string): string | null {
  const card = readMuseQuestionCard(pane);
  if (card) return card.identity;
  const live = museQuestionScreen(pane);
  if (!live) return null;
  return `muse-question\n${live.running === null ? "(clipped)" : live.running.replace(/^\S /, "").replace(/ — running \(.*$/, "")}`;
}

const MUSE_QUESTION_OPTION = /^ {2}(⟩| ) (\d+)\. (\S.*)$/;
const MUSE_QUESTION_CONTINUATION = /^ {7,}\S/;
const MUSE_QUESTION_NONE_HINT = "Optionally, add details in notes (tab).";
const MUSE_QUESTION_INSTRUCTION = "Tell Muse what to do instead";
const MUSE_QUESTION_INSTRUCTION_HINT = "Type a direct instruction instead of answering.";
const MUSE_QUESTION_CLARIFY = /^ {4}Clarify: (.*)$/;
const MUSE_QUESTION_CLARIFY_CONTINUATION = /^ {4}\S/;

/**
 * M-4287: the live question read as a card a person can answer from the chat — only its plainest page: the running row
 * on screen, one question, single choice, the whole question shown (no `…`), no preview box, no note being written
 * (`tests/fixtures/muse-1.4.28/question-*`). Every other page stays held for the pane (museQuestionActive). The options
 * are the model's own plus muse's "None of the above"; on 1.4.28 the "Tell Muse what to do instead" row is the card's
 * typed answer, reached only with the cursor on it (`typeOnRow`): typing there opens `Clarify: <text>▌`, the freetext
 * page, and Enter sends it. A narrow pane puts a built-in row's hint, or the rest of a long label, on further rows (7
 * or more spaces in): a hint is dropped, a label joined. Esc is never offered: muse's Esc interrupts the whole turn.
 */
export function readMuseQuestionCard(pane: string): RemoteQuestionCard | null {
  const live = museQuestionScreen(pane);
  if (!live || live.running === null || live.footer !== MUSE_QUESTION_SINGLE_FOOTER) return null;
  const header = live.running.replace(/^\S Request user input /, "").replace(/ — running \(.*$/, "").trim();
  if (!header || header.includes(",")) return null;   // several questions: the pane's own pages
  const question: string[] = [];
  const rows: Array<{ title: string; cursor: boolean }> = [];
  let clarify: string[] | null = null;
  for (const row of live.rows.slice(live.runningRows)) {
    if (!row.trim()) continue;   // muse spaces the running row, the question, the options and the hints apart
    const option = MUSE_QUESTION_OPTION.exec(row);
    if (clarify !== null) {
      if (!MUSE_QUESTION_CLARIFY_CONTINUATION.test(row)) return null;
      clarify.push(row.slice(4));
    } else if (option && Number(option[2]) === rows.length + 1) {
      rows.push({ title: option[3]!, cursor: option[1] === "⟩" });
    } else if (rows.length === 0) {
      // The question (2-space indent). A preview box, or the `…` of a question a short pane cut, is the pane's.
      if (!/^ {2}\S/.test(row) || /^ {2}[┌│└]/.test(row) || row.trim() === "…") return null;
      question.push(row.slice(2));
    } else if (MUSE_QUESTION_CLARIFY.test(row)) {
      clarify = [MUSE_QUESTION_CLARIFY.exec(row)![1]!];
    } else if (MUSE_QUESTION_CONTINUATION.test(row)) {
      rows[rows.length - 1]!.title += ` ${row.trim()}`;
    } else {
      return null;   // a note being written, or a shape this reader does not know
    }
  }
  if (question.length === 0 || rows.length < 3) return null;
  const squash = (text: string) => text.replace(/ +/g, " ").trim();
  const hinted = (title: string, label: string, hint: string) => squash(title) === `${label} ${hint}`;
  const freeText = hinted(rows[rows.length - 1]!.title, MUSE_QUESTION_INSTRUCTION, MUSE_QUESTION_INSTRUCTION_HINT);
  const choices = freeText ? rows.slice(0, -1) : rows;
  if (!hinted(choices[choices.length - 1]!.title, "None of the above", MUSE_QUESTION_NONE_HINT)) return null;
  if (clarify !== null && !freeText) return null;
  const at = rows.findIndex(row => row.cursor);
  if (at < 0 || rows.filter(row => row.cursor).length !== 1) return null;
  const options: RemoteCardOption[] = choices.map((row, index) => ({
    n: index + 1, title: index === choices.length - 1 ? "None of the above" : squash(row.title), recommended: false, description: null,
  }));
  let typed: string | null = null;
  if (clarify !== null) {
    // Being edited: the caret ends it. Left by Esc (no caret), Enter's effect is not known: the pane's.
    const text = clarify.join(" ").trimEnd();
    if (!text.endsWith("▌") || at !== rows.length - 1) return null;
    typed = text.slice(0, -1);
  }
  const titles = options.map(option => `${option.n}. ${option.title}`).join("\n");
  return {
    kind: "question", identity: `muse-question\n${header}\n${question.join("\n")}\n${titles}\n${freeText ? "instruction" : ""}`,
    title: "Question", question: question.join("\n").trim(), page: typed !== null ? "freetext" : "options", options, freeText,
    cursor: typed !== null ? null : at, typed, rowWidth: live.width, noSkip: true, ...(freeText ? { typeOnRow: true as const } : {}),
  };
}

/**
 * #1796: the fallback `/model` set, used only when muse's on-disk provider
 * catalog is missing or unreadable. It mirrors what the 1.4.7 picker shows
 * (visible rows only — no `-contributor` ids); the live catalog remains the
 * source of truth whenever it can be read.
 */
const MUSE_MODEL_FALLBACK: readonly ModelOption[] = [
  { id: "muse-wonder-1.0", label: "muse-wonder-1.0" },
  { id: "muse-spark-1.3", label: "muse-spark-1.3" },
  { id: "muse-spark-1.2", label: "muse-spark-1.2" },
];

/**
 * #1796: read the provider catalog muse caches on disk
 * (`<state>/model-catalog/<provider>__<profile>.json`). Bounded (at most 16
 * files, 256 KiB each) and best-effort — anything unexpected yields the
 * fallback. Listed rows only: `visibility: "visible"` is what the 1.4.7
 * picker shows (the `-contributor` siblings and the image model are hidden),
 * and a null `context_limit` additionally marks a non-chat model. File order
 * is kept and ids deduped.
 *
 * `stateDir` is injectable for tests; production passes nothing and reads the
 * host state dir (the fleet never isolates XDG_DATA_HOME, mirroring the
 * session lookup).
 */
export function readMuseModelCatalog(stateDir?: string): ModelOption[] {
  return readMuseCachedCatalog(stateDir) ?? [...MUSE_MODEL_FALLBACK];
}

/** M-3180: the models muse's own cached catalog lists as visible; null when it has none (no cache: the fallback list is a guess). */
export function readMuseCachedCatalog(stateDir?: string): ModelOption[] | null {
  // Root resolution mirrors the binary, not XDG_STATE_HOME: 1.4.7 builds its
  // state dir as `$XDG_DATA_HOME/muse` or `$HOME/.local/share/muse`
  // (MUSE_SESSIONS uses the same root).
  const base = process.env.XDG_DATA_HOME
    ? join(process.env.XDG_DATA_HOME, "muse")
    : join(homedir(), ".local", "share", "muse");
  const dir = join(stateDir ?? base, "model-catalog");
  try {
    const files = readdirSync(dir).filter(f => f.endsWith(".json")).sort().slice(0, 16);
    if (files.length === 0) return null;
    const seen = new Set<string>();
    const out: ModelOption[] = [];
    for (const file of files) {
      const path = join(dir, file);
      try {
        if (statSync(path).size > 262_144) continue;
        const parsed: unknown = JSON.parse(readFileSync(path, "utf-8"));
        const rows = (parsed as { rows?: unknown }).rows;
        if (!Array.isArray(rows)) continue;
        for (const row of rows.slice(0, 256)) {
          const r = row as { model_id?: unknown; display_label?: unknown; context_limit?: unknown; visibility?: unknown };
          if (typeof r.model_id !== "string" || r.model_id === "" || r.visibility !== "visible") continue;
          // A `-contributor` suffix is a legacy spelling of contributor mode,
          // not a model — excluded even if some profile ever marks it visible.
          if (r.model_id.endsWith("-contributor")) continue;
          if (r.context_limit == null) continue;
          if (seen.has(r.model_id)) continue;
          seen.add(r.model_id);
          out.push({ id: r.model_id, label: typeof r.display_label === "string" && r.display_label !== "" ? r.display_label : r.model_id });
        }
      } catch { /* one bad file never hides the rest */ }
    }
    return out.length > 0 ? out : null;
  } catch {
    return null;
  }
}

/**
 * M-5301: every other approval muse can draw. The 1.5.1 binary has five headers ("Would you like to run the following
 * command?", "… allow this network access?", "… file access?", "… tool action?", "… memory write?"); museApprovalBlock
 * knows the first, in the layouts captured so far. The older "Allow this tool?" is in no capture and not in that binary.
 * All of them are held and none is answered: their options differ, and the network one preselects "Yes, don't ask again
 * this session" (tests/fixtures/muse-1.5.1/prompts-m5301).
 */
const MUSE_ASK = /Would you like to |Approval request · |(?:Allow|Approve) this (?:tool|command)\b|1[.)]?[ \t]+(?:Allow|Approve|Yes, proceed)\b|^[ \t]*Change approval defaults in \/permissions/im;
const MUSE_ASK_HEADER = /^[ \t]*(?:Would you like to |Approval request · |(?:Allow|Approve) this (?:tool|command)\b)/i;
const MUSE_ASK_OPTION = /^([ \t]*)([❯›⟩>]?)[ \t]*(\d)[.)]?[ \t]+(\S.*)$/;
/** An approval's own menu or footer, for a prompt whose header is not on the screen. "Allow once": MUSE_HOST_TRUST_PROMPT. */
const MUSE_ASK_FIRST = /^(?:Allow(?! once\b)|Approve|Yes, proceed)\b/i;
const MUSE_ASK_FOOTER = /^[ \t]*Change approval defaults in \/permissions[ \t]*$/i;
/**
 * The live approval's rows, header to last option, or null. A request can be any height (a memory's text, a long path), so
 * its header may be far above the menu or scrolled off the screen: the menu at the bottom is what the next Enter answers.
 * Live means it owns the input: either it replaces the input box (every captured approval does), or it sits directly on
 * top of the box, as muse's question dialog does. In the second place a reply can quote one, so there it must look drawn,
 * not quoted: header and cursor in the first column (muse indents a reply's rows, transcript-quote / transcript-fence)
 * and nothing but its footer before the box.
 */
function museAskBlock(pane: string): string[] | null {
  const screen = stripSgr(pane).replace(/\r/g, "").split("\n");
  while (screen.length && !screen[screen.length - 1]!.trim()) screen.pop();
  const box = museLiveBox(pane, MUSE_BUSY);
  if (box === null && museFreeComposerLayout(screen, MUSE_BUSY)) return null;
  let end = box ? box.top : museBottomSeparator(screen);
  if (end < 0) end = screen.length;
  const rows = box ? box.rows : screen;
  let start = 0;
  for (let i = end - 1; i >= 0; i--) if (MUSE_SEPARATOR.test(rows[i]!)) { start = i + 1; break; }
  const block = rows.slice(start, end).filter(row => row.trim());
  const options = block.map(row => MUSE_ASK_OPTION.exec(row));
  const first = options.map(option => option?.[3]).lastIndexOf("1");
  const last = options.map(option => option !== null).lastIndexOf(true);
  // Where the input box would be, an approval's own last row is enough: its options can wrap until none is on the screen.
  const footed = !box && MUSE_ASK_FOOTER.test(block.at(-1) ?? "");
  if (!footed && (first < 0 || last <= first)) return null;
  const head = block.slice(0, first).map(row => MUSE_ASK_HEADER.test(row)).lastIndexOf(true);
  if (box) {
    if (block.length - 1 - last > 2) return null;   // only the footer is between the menu and the box
    const menu = options.slice(first, last + 1), cursors = menu.filter(option => option?.[2]);
    if (head < 0 || /^[ \t]/.test(block[head]!) || menu.includes(null)) return null;
    if (cursors.length !== 1 || cursors[0]![1] !== "") return null;
  } else if (head < 0 && !footed && !MUSE_ASK_FIRST.test(options[first]![4]!)) return null;
  // Without its header, all that is left of the request tells it from the next one.
  return block.slice(Math.max(head, 0), last < 0 ? undefined : last + 1);
}
export function museAskActive(pane: string): boolean { return museAskBlock(pane) !== null; }
/** Which request: its words and options, never the cursor or the footer ("keys active in a moment"). */
export function museAskIdentity(pane: string): string | null {
  const rows = museAskBlock(pane);
  return rows && `muse-ask:${createHash("sha256").update(JSON.stringify(rows.map(row => row.replace(/^[ \t]*[❯›⟩>]?[ \t]*/, "").trimEnd()))).digest("hex")}`;
}

/**
 * M-5670: strict remoteCard readers for Muse's held approval prompts (command, file access, network access, tool action)
 * and `Local work is still active` quit menu, plus reusable `museApprovalBodyOmitted` for M-5662.
 *
 * Security invariants (#6005 / #6007 / #6018 / M-5670):
 * - Full-pane-width top & bottom `────` separators (`sepWidth >= 40` and `>= maxRowWidth`) + live `museStatusFooter`.
 * - Single exact heading anchored at top of block (4 real-captured headers only; excludes staged "Approval request ·",
 *   uncaptured memory-write, login menu, and synthetic-only host-trust prompt).
 * - Zero column-0 (or <2-space indented) non-blank rows inside the body; duplicate heading anywhere above options -> null.
 * - Omitted command rows (`… N command rows omitted` / `ctrl+o view full`) -> fail closed (null, text-only hold).
 * - `humanOnly: true`, `webOnly: true` (= requiresAdmin: admin-only buttons in chat + redaction), `noSkip: true`.
 * - Standing workspace/session/always allow choices are never offered from chat (only one-time allow + `(esc)` refusal).
 * - `MUSE_LOCAL_WORK_QUIT` offers Stay only (`submitKey: "Escape"`); "Exit anyway" stays terminal-only.
 */
const MUSE_CARD_MIN_SEP_WIDTH = 40;
const MUSE_CARD_APPROVAL_HEADERS = new Set([
  "Would you like to run the following command?",
  "Would you like to allow this file access?",
  "Would you like to allow this network access?",
  "Would you like to allow this tool action?",
]);
const MUSE_ANY_APPROVAL_HEADING = /Would you like to (?:run the following command|allow this (?:file access|network access|tool action|memory write))\?|Approval request · /;
const MUSE_OMITTED_BODY_ROW = /^[ \t]*… \d+ .* omitted\b|\bctrl\+o view full\b/i;
const MUSE_CARD_CURSOR_OPT = /^([❯›⟩]) (\d+)\. (\S.*)$/;
const MUSE_CARD_PLAIN_OPT = /^  (\d+)\. (\S.*)$/;
const MUSE_CARD_ONCE_ALLOW = /^(?:Yes, proceed \(y\)|Allow this stage once \(y\))$/;
const MUSE_CARD_ESC_REFUSAL = /^(?:No, and tell Muse Code what to do differently \(esc\)|Abort the entire command \(esc\))$/;
const MUSE_QUIT_OPT1_ROW = /^  (?:([❯›⟩]) |  )1\. Exit anyway$/;
const MUSE_QUIT_OPT2_ROW = /^  (?:([❯›⟩]) |  )2\. Stay$/;
const MUSE_QUIT_HEADING_ANY = /Local work is still active/;

function museMaxRowWidth(screen: readonly string[]): number {
  let max = 0;
  for (const row of screen) {
    const len = row.trimEnd().length;
    if (len > max) max = len;
  }
  return max;
}

/**
 * M-5670 / M-5662 reusable detector: returns true when a live Muse approval prompt has omitted body rows
 * (`… N command rows omitted` / `ctrl+o view full command`), meaning the terminal itself hides part of the command.
 */
export function museApprovalBodyOmitted(pane: string): boolean {
  if (pane.length > 256_000) return false;
  const screen = stripSgr(pane).replace(/\r/g, "").split("\n");
  while (screen.length && !screen[screen.length - 1]!.trim()) screen.pop();
  const bottom = museBottomSeparator(screen);
  if (bottom < 0 || !museStatusFooter(screen, bottom, MUSE_BUSY)) return false;
  if (museFreeComposerLayout(screen, MUSE_BUSY) || museInputBox(pane, MUSE_BUSY) !== null) return false;
  let top = -1;
  for (let i = bottom - 1; i >= 0; i--) {
    if (MUSE_SEPARATOR.test(screen[i]!)) { top = i; break; }
  }
  if (top < 0) return false;
  let headIdx = -1;
  for (let i = top + 1; i < bottom; i++) {
    if (!screen[i]!.trim()) continue;
    headIdx = i;
    break;
  }
  if (headIdx < 0 || !MUSE_CARD_APPROVAL_HEADERS.has(screen[headIdx]!.trimEnd())) return false;
  for (let i = headIdx + 1; i < bottom; i++) {
    if (MUSE_OMITTED_BODY_ROW.test(screen[i]!)) return true;
  }
  return false;
}

/** M-5670: strict remoteCard reader for Muse's 4 real-captured approval prompts (command, file, network, tool action). */
export function readMuseApprovalCard(pane: string): RemoteQuestionCard | null {
  if (pane.length > 256_000) return null;
  const screen = stripSgr(pane).replace(/\r/g, "").split("\n");
  while (screen.length && !screen[screen.length - 1]!.trim()) screen.pop();
  const bottom = museBottomSeparator(screen);
  if (bottom < 0 || !museStatusFooter(screen, bottom, MUSE_BUSY)) return null;
  if (museFreeComposerLayout(screen, MUSE_BUSY) || museInputBox(pane, MUSE_BUSY) !== null) return null;

  const sepWidth = screen[bottom]!.trimEnd().length;
  if (sepWidth < MUSE_CARD_MIN_SEP_WIDTH || sepWidth < museMaxRowWidth(screen)) return null;

  let top = -1;
  for (let i = bottom - 1; i >= 0; i--) {
    if (MUSE_SEPARATOR.test(screen[i]!)) { top = i; break; }
  }
  if (top < 0 || screen[top]!.trimEnd().length !== sepWidth) return null;

  // Heading: first non-blank row inside (top, bottom) MUST be at column 0 and one of the 4 captured approval headers.
  let headIdx = -1;
  for (let i = top + 1; i < bottom; i++) {
    if (screen[i]!.trim()) { headIdx = i; break; }
  }
  if (headIdx < 0) return null;
  const heading = screen[headIdx]!.trimEnd();
  if (!MUSE_CARD_APPROVAL_HEADERS.has(heading)) return null;

  // Footer: last non-blank row before `bottom` MUST be exact `Change approval defaults in /permissions` at column 0.
  let footerIdx = -1;
  for (let i = bottom - 1; i > headIdx; i--) {
    if (screen[i]!.trim()) { footerIdx = i; break; }
  }
  if (footerIdx < 0 || screen[footerIdx]!.trimEnd() !== "Change approval defaults in /permissions") return null;

  // Options: contiguous single-line numbered rows `1..k` directly above `footerIdx`, with exactly one cursor at col 0.
  const parsedOpts: Array<{ idx: number; n: number; title: string; selected: boolean }> = [];
  let optScan = footerIdx - 1;
  while (optScan > headIdx && !screen[optScan]!.trim()) optScan--;
  while (optScan > headIdx) {
    const row = screen[optScan]!.trimEnd();
    const cur = MUSE_CARD_CURSOR_OPT.exec(row);
    const plain = cur ? null : MUSE_CARD_PLAIN_OPT.exec(row);
    if (!cur && !plain) break;
    const n = Number(cur ? cur[2] : plain![1]);
    const title = (cur ? cur[3] : plain![2])!.trim();
    parsedOpts.unshift({ idx: optScan, n, title, selected: cur !== null });
    optScan--;
  }
  if (parsedOpts.length < 2 || parsedOpts.length > 4) return null;
  let cursor = -1;
  for (let i = 0; i < parsedOpts.length; i++) {
    if (parsedOpts[i]!.n !== i + 1) return null;
    if (parsedOpts[i]!.selected) {
      if (cursor >= 0) return null;
      cursor = i;
    }
  }
  if (cursor < 0) return null;
  const firstOptIdx = parsedOpts[0]!.idx;

  // Last option must be one of Muse's known `(esc)` refusal choices.
  if (!MUSE_CARD_ESC_REFUSAL.test(parsedOpts[parsedOpts.length - 1]!.title)) return null;

  // Reject duplicate headings anywhere above the options (forged heading in scrollback or command body).
  let headingCount = 0;
  for (let i = 0; i < firstOptIdx; i++) {
    if (MUSE_ANY_APPROVAL_HEADING.test(screen[i]!)) headingCount++;
  }
  if (headingCount !== 1) return null;

  // Validate body rows strictly between `headIdx + 1` and `firstOptIdx - 1`:
  // - At least one non-blank body row.
  // - Zero column-0 (or <2-space indented) non-blank rows.
  // - Zero omitted-row markers (`… N command rows omitted` / `ctrl+o view full`).
  // - Zero forged footer or cursor option lines.
  const rawBodyLines: string[] = [];
  for (let i = headIdx + 1; i < firstOptIdx; i++) {
    const row = screen[i]!.trimEnd();
    if (!row.trim()) continue;
    if (MUSE_OMITTED_BODY_ROW.test(row)) return null;
    if (!/^ {2,}\S/.test(row)) return null;
    if (/Change approval defaults in \/permissions/.test(row)) return null;
    if (MUSE_CARD_CURSOR_OPT.test(row)) return null;
    rawBodyLines.push(row);
  }
  if (rawBodyLines.length === 0) return null;

  // Standing workspace/session/always allow choices stay in the terminal: offer only one-time allow + (esc) refusal.
  // Keep `row: i` (real pane row index) and real pane `cursor` so walking from a preselected standing option (e.g.
  // network access cursor=1) reaches row 0 accurately via Up+Enter.
  const options: RemoteCardOption[] = [];
  for (let i = 0; i < parsedOpts.length; i++) {
    const o = parsedOpts[i]!;
    if (MUSE_CARD_ONCE_ALLOW.test(o.title)) {
      options.push({ n: options.length + 1, title: o.title, recommended: false, description: null, row: i });
    } else if (MUSE_CARD_ESC_REFUSAL.test(o.title)) {
      options.push({ n: options.length + 1, title: o.title, recommended: false, description: null, submitKey: "Escape" });
    }
  }
  if (options.length < 2) return null;

  const question = [heading, ...rawBodyLines.map(r => r.slice(2))].join("\n");
  const identity = `muse-approval:${createHash("sha256").update(
    JSON.stringify([heading, ...rawBodyLines, ...parsedOpts.map(o => o.title)]),
  ).digest("hex")}`;

  return {
    kind: "question",
    identity,
    title: "Muse",
    question,
    approval: true,
    page: "options",
    options,
    freeText: false,
    cursor,
    typed: null,
    rowWidth: 0,
    noSkip: true,
    webOnly: true,
    humanOnly: true,
  };
}

/**
 * M-5670: strict remoteCard reader for Muse's `Local work is still active` quit menu.
 * Per M-5670 ruling, chat offers only `Stay` (`submitKey: "Escape"`); "Exit anyway" stays terminal-only.
 */
export function readMuseLocalWorkQuitCard(pane: string): RemoteQuestionCard | null {
  if (pane.length > 256_000 || !museLocalWorkQuitActive(pane)) return null;
  const screen = stripSgr(pane).replace(/\r/g, "").split("\n");
  while (screen.length && !screen[screen.length - 1]!.trim()) screen.pop();
  const bottom = museBottomSeparator(screen);
  if (bottom < 0 || !museStatusFooter(screen, bottom, MUSE_BUSY)) return null;
  if (museFreeComposerLayout(screen, MUSE_BUSY)) return null;

  const sepWidth = screen[bottom]!.trimEnd().length;
  if (sepWidth < MUSE_CARD_MIN_SEP_WIDTH || sepWidth < museMaxRowWidth(screen)) return null;

  let top = -1;
  for (let i = bottom - 1; i >= 0; i--) {
    if (MUSE_SEPARATOR.test(screen[i]!)) { top = i; break; }
  }
  if (top < 0 || screen[top]!.trimEnd().length !== sepWidth) return null;

  // Inside (top, bottom): optional empty `❯`, then exact `  Local work is still active`.
  let scan = top + 1;
  while (scan < bottom && !screen[scan]!.trim()) scan++;
  if (scan < bottom && screen[scan]!.trimEnd() === "❯") {
    scan++;
    while (scan < bottom && !screen[scan]!.trim()) scan++;
  }
  if (scan >= bottom || screen[scan]!.trimEnd() !== "  Local work is still active") return null;
  const headIdx = scan;

  // Last non-blank row before `bottom` must be exact `  Enter to confirm · Esc to cancel`.
  let hintIdx = -1;
  for (let i = bottom - 1; i > headIdx; i--) {
    if (screen[i]!.trim()) { hintIdx = i; break; }
  }
  if (hintIdx < 0 || screen[hintIdx]!.trimEnd() !== "  Enter to confirm · Esc to cancel") return null;

  // Two contiguous option rows directly above `hintIdx`: `1. Exit anyway` and `2. Stay`, with exactly one cursor.
  let opt2Idx = hintIdx - 1;
  while (opt2Idx > headIdx && !screen[opt2Idx]!.trim()) opt2Idx--;
  const opt1Idx = opt2Idx - 1;
  if (opt1Idx <= headIdx) return null;
  const m1 = MUSE_QUIT_OPT1_ROW.exec(screen[opt1Idx]!.trimEnd());
  const m2 = MUSE_QUIT_OPT2_ROW.exec(screen[opt2Idx]!.trimEnd());
  if (!m1 || !m2) return null;
  if ((m1[1] ? 1 : 0) + (m2[1] ? 1 : 0) !== 1) return null;

  // Reject duplicate heading anywhere above the options.
  let headingCount = 0;
  for (let i = 0; i < opt1Idx; i++) {
    if (MUSE_QUIT_HEADING_ANY.test(screen[i]!)) headingCount++;
  }
  if (headingCount !== 1) return null;

  // Every non-blank body row between heading and option 1 must be at least 2-space indented (zero col-0 rows).
  const bodyLines: string[] = [];
  for (let i = headIdx + 1; i < opt1Idx; i++) {
    const row = screen[i]!.trimEnd();
    if (!row.trim()) continue;
    if (!/^ {2,}\S/.test(row)) return null;
    bodyLines.push(row);
  }
  if (bodyLines.length === 0) return null;

  const question = ["Local work is still active", ...bodyLines.map(r => r.slice(2))].join("\n");
  const identity = `muse-quit:${createHash("sha256").update(JSON.stringify(["Local work is still active", ...bodyLines])).digest("hex")}`;

  return {
    kind: "question",
    identity,
    title: "Muse",
    question,
    page: "options",
    options: [{ n: 1, title: "Stay", recommended: true, description: null, submitKey: "Escape" }],
    freeText: false,
    cursor: null,
    typed: null,
    rowWidth: 0,
    noSkip: true,
    webOnly: true,
    humanOnly: true,
  };
}

/**
 * M-5697: Muse 1.5.5 startup/resume loading spinners (`◇ Preparing workspace`, `◈ Restoring conversation`,
 * `◈ Validating session data`, …). Muse prints its `Muse Code 1.5.5` splash banner *during* these phases, long before
 * opening the session or falling back to the resume picker. Active only while no live `❯` composer is on screen.
 */
export const MUSE_STARTUP_LOADING = /^[ \t]*[◇◈◆][ \t]+(?:Initializing runtime|Restoring conversation|Validating session data|Restoring permissions|Preparing workspace|Reading session log|Starting fresh session)[ \t]*$/m;
const MUSE_STARTUP_LOADING_LINE = /^[ \t]*[◇◈◆][ \t]+(?:Initializing runtime|Restoring conversation|Validating session data|Restoring permissions|Preparing workspace|Reading session log|Starting fresh session)[ \t]*$/;

export function museStartupLoadingActive(pane: string): boolean {
  if (museInputBox(pane, MUSE_BUSY) !== null) return false;
  const rows = stripSgr(pane).replace(/\r/g, "").split("\n").map(r => r.trimEnd()).filter(r => r.trim());
  if (rows.length === 0) return false;
  return rows.slice(-4).some(r => MUSE_STARTUP_LOADING_LINE.test(r));
}

/**
 * M-5697: Muse 1.5.5's full-screen alternate-buffer `"Resume a previous session"` picker (captured live in
 * tests/fixtures/muse-1.5.5-m5697/). Shown when `muse resume <id>` cannot acquire `.session.lock` (e.g. held by
 * another window or a dying `muse serve` host) or when invoked with no id.
 *
 * Structural anchors (immune to transcript quotes):
 *  - No live `❯` composer on screen.
 *  - Top header `  Resume a previous session` followed within 3 non-blank rows by `  Filter: [Cwd] All  Sort: [Updated] Created`.
 *  - Bottom footer carrying `<n> / <m> · <p>%  enter resume  esc exit|clear  ctrl+c exit` and `ctrl+o ... view  ctrl+t transcript`.
 */
export const MUSE_RESUME_PICKER = /^[ \t]*Resume a previous session[ \t]*$/m;
const MUSE_RESUME_PICKER_HEAD = /^ {2}Resume a previous session$/;
const MUSE_RESUME_PICKER_BAR = /^ {2}Filter: \[?Cwd\]? \[?All\]? {2}Sort: \[?Updated\]? \[?Created\]?$/;
const MUSE_RESUME_PICKER_FOOTER1 = /^[ \t]*(\d+) \/ (\d+) · \d+%[ \t]+enter resume[ \t]+esc (?:exit|clear)[ \t]+ctrl\+c exit\b/;
const MUSE_RESUME_PICKER_FOOTER2 = /^[ \t]*ctrl\+o (?:comfortable|dense) view[ \t]+ctrl\+t transcript\b/;
const MUSE_RESUME_PICKER_EMPTY_MSG = /^[ \t]*(?:No selectable sessions found\.|No saved sessions found\.|No sessions for this workspace\.|No sessions match this search\.)/;

function museResumePickerState(pane: string): { empty: boolean; identity: string } | null {
  if (museInputBox(pane, MUSE_BUSY) !== null) return null;
  const rawRows = stripSgr(pane).replace(/\r/g, "").split("\n").map(r => r.trimEnd());
  while (rawRows.length && !rawRows[rawRows.length - 1]!.trim()) rawRows.pop();
  if (museFreeComposerLayout(rawRows, MUSE_BUSY)) return null;
  const nonBlank = rawRows.filter(r => r.trim());
  if (nonBlank.length < 4) return null;

  const headIdx = nonBlank.slice(0, 4).findIndex(r => MUSE_RESUME_PICKER_HEAD.test(r));
  if (headIdx < 0) return null;
  const barRel = nonBlank.slice(headIdx + 1, headIdx + 4).findIndex(r => MUSE_RESUME_PICKER_BAR.test(r));
  if (barRel < 0) return null;

  const tail = nonBlank.slice(-5);
  const f1 = tail.find(r => MUSE_RESUME_PICKER_FOOTER1.test(r));
  const f2 = tail.find(r => MUSE_RESUME_PICKER_FOOTER2.test(r));
  if (!f1 || !f2) return null;

  const countMatch = MUSE_RESUME_PICKER_FOOTER1.exec(f1)!;
  const totalSelectable = Number(countMatch[2]);
  const empty = totalSelectable === 0 || nonBlank.some(r => MUSE_RESUME_PICKER_EMPTY_MSG.test(r));
  const excluded = nonBlank.find(r => /session(?:s)? open elsewhere (?:was|were) excluded/i.test(r)) ?? "";
  const alreadyOpen = nonBlank.find(r => /already open in another window/i.test(r)) ?? "";
  const identity = `muse-resume-picker:${empty ? "empty" : "populated"}:${createHash("sha256").update(
    JSON.stringify([nonBlank[headIdx], nonBlank[headIdx + 1 + barRel], excluded, alreadyOpen, totalSelectable]),
  ).digest("hex").slice(0, 16)}`;
  return { empty, identity };
}

export function museResumePickerActive(pane: string): boolean {
  return museResumePickerState(pane) !== null;
}

export function museResumePickerEmpty(pane: string): boolean {
  return museResumePickerState(pane)?.empty === true;
}

export function museResumePickerIdentity(pane: string): string | null {
  return museResumePickerState(pane)?.identity ?? null;
}

const MUSE_RESUME_PICKER_EMPTY_DIALOG: RuntimeDialog = {
  pattern: MUSE_RESUME_PICKER,
  isActive: museResumePickerEmpty,
  requestIdentity: museResumePickerIdentity,
  keys: [],
  holdOnly: true,
  blocksDelivery: true,
  inputBlocked: true,
  humanOnly: true,
  description: "Muse resume session picker has no selectable sessions — needs human intervention (rule 12)",
};

const MUSE_RESUME_PICKER_DIALOG: RuntimeDialog = {
  pattern: MUSE_RESUME_PICKER,
  isActive: pane => museResumePickerActive(pane) && !museResumePickerEmpty(pane),
  requestIdentity: museResumePickerIdentity,
  keys: [],
  holdOnly: true,
  blocksDelivery: true,
  inputBlocked: true,
  humanOnly: true,
  description: "Muse resume session picker — holding, never typing into its filter or guessing a session",
};

const execFileAsync = promisify(execFile);

/** Locate `<sessionsRoot>/<YYYY>/<MM>/<DD>/<sessionId>/.session.lock` if present on disk. */
export function museSessionLockPath(sessionId: string, sessionsRoot = join(homedir(), ".local", "share", "muse", "sessions")): string | null {
  if (!SESSION_ID_RE.test(sessionId)) return null;
  try {
    for (const dir of museSessionDirs(sessionsRoot)) {
      if (basename(dir) === sessionId) {
        const lockPath = join(dir, ".session.lock");
        if (existsSync(lockPath)) return lockPath;
      }
    }
  } catch { /* unreadable */ }
  return null;
}

/** Non-blocking flock(1) probe: true iff another process currently holds an advisory lock on `lockPath`. */
export async function isMuseSessionLockHeld(lockPath: string): Promise<boolean> {
  if (!existsSync(lockPath)) return false;
  try {
    await execFileAsync("flock", ["-n", lockPath, "true"], { timeout: 1_500 });
    return false;
  } catch (err) {
    const code = (err as { code?: unknown }).code;
    // flock exits 1 when the lock is currently held; ENOENT/other errors fail safe (unknown -> false).
    return code === 1;
  }
}

/**
 * M-5697: locate any detached `muse serve` session-host process owned by THIS exact AgEnD instance.
 * Safety invariant: requires BOTH exact NUL-delimited env markers (`AGEND_INSTANCE_NAME` AND `XDG_CONFIG_HOME`
 * matching this instance's isolated muse-xdg dir) plus a `muse` `serve` cmdline. Never matches a human's terminal
 * window or another AgEnD instance.
 */
export function findOwnedMuseServePids(
  instanceName: string,
  isolatedXdgConfigHome: string,
  procRoot = "/proc",
): number[] {
  if (!instanceName || !isolatedXdgConfigHome) return [];
  const wantInstance = `AGEND_INSTANCE_NAME=${instanceName}`;
  const wantXdg = `XDG_CONFIG_HOME=${isolatedXdgConfigHome}`;
  const matched: number[] = [];
  let entries: string[];
  try { entries = readdirSync(procRoot); } catch { return matched; }
  for (const entry of entries) {
    if (!/^\d+$/.test(entry)) continue;
    const pid = Number(entry);
    if (!Number.isSafeInteger(pid) || pid <= 1 || pid === process.pid) continue;
    try {
      const cmdRaw = readFileSync(join(procRoot, entry, "cmdline"), "utf-8");
      const argv = cmdRaw.split("\0").filter(Boolean);
      if (argv.length < 2) continue;
      if (!basename(argv[0]!).toLowerCase().includes("muse")) continue;
      if (!argv.slice(1).includes("serve")) continue;
      const envEntries = readFileSync(join(procRoot, entry, "environ"), "utf-8").split("\0");
      if (envEntries.includes(wantInstance) && envEntries.includes(wantXdg)) matched.push(pid);
    } catch { /* process exited or unreadable (different UID) */ }
  }
  return matched;
}

/** Poll boundedly for a session lock to clear (never signals external processes, never drops session-id). */
export async function waitForMuseSessionLockRelease(
  lockPath: string,
  opts?: { timeoutMs?: number; pollMs?: number; isHeld?: (p: string) => Promise<boolean> },
): Promise<"free" | "held" | "absent"> {
  if (!existsSync(lockPath)) return "absent";
  const isHeld = opts?.isHeld ?? isMuseSessionLockHeld;
  const timeoutMs = opts?.timeoutMs ?? 5_000;
  const pollMs = opts?.pollMs ?? 250;
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (!existsSync(lockPath)) return "absent";
    if (!(await isHeld(lockPath))) return "free";
    const left = deadline - Date.now();
    if (left <= 0) return "held";
    await new Promise(r => setTimeout(r, Math.min(pollMs, left)));
  }
}

/**
 * Meta Muse Code — the `muse` CLI (v1.3.0 verified).
 *
 * Everything below was confirmed against live sessions on 2026-09-22 rather
 * than read out of `--help`, because the two disagree in the places that
 * matter. Three findings shaped this file:
 *
 *   1. The input prompt `❯` stays on screen the entire time muse works, so the
 *      ready pattern alone can never say "idle" — hence getBusyPattern().
 *   2. Ctrl+C is QUIT (twice), not cancel. The TUI's own hint is "esc to
 *      interrupt", and Escape is what stops a run. Wiring C-c to cancel would
 *      have left every instance one stray keypress from death.
 *   3. `--disable-approval` alone still stops at a workspace-trust dialog. It
 *      needs `--trust-workspace` beside it to reach the prompt unattended.
 */
export class MuseBackend implements CliBackend {
  /**
   * #1510: the reply-completion guard covers muse, its turn end read from the session log (run `started` /
   * `terminal`, recorded on 1.4.4 in tests/fixtures/reply-guard-1510): between a run and the run a mid-run message
   * starts, the pane shows one idle frame — the log does not.
   */
  readonly replyCompletionGuard = true;
  readonly turnEndFromTranscript = true;
  readonly binaryName = "muse";
  private binaryPath: string;
  private readonly sharedXdgConfigHome: string;
  // Cached from buildCommand/writeConfig so getSessionId() (which takes no
  // args) can match sessions against this instance's workspace.
  private workingDirectory?: string;
  /** Cached instance name for owned-host identification during afterStop() (M-5697). */
  private lastInstanceName?: string;
  /** Owner-bound faint-placeholder debug; constructing another MuseBackend must not replace this. */
  private placeholderDebug?: MusePlaceholderDebug;

  constructor(private instanceDir: string) {
    this.binaryPath = resolveBinary("muse");
    this.sharedXdgConfigHome = resolve(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"));
  }

  private launchedSessionId: string | null = null;
  workingSessionId(): string | null { return this.launchedSessionId; }
  private launchResumes = false;
  /** The saved id is the newest session of the workspace (getSessionId), whoever made it. */
  launchedConversation(): "folder" | "fresh" { return this.launchResumes ? "folder" : "fresh"; }

  buildCommand(config: CliBackendConfig): string {
    this.launchedSessionId = null;
    this.workingDirectory = config.workingDirectory;
    this.lastInstanceName = config.instanceName;
    this.launchResumes = false;

    // `muse` on PATH is a launcher script that checks for a new release, may
    // replace the binary underneath us, and records an update notice that the
    // next start prints. A fleet agent can run for days; an update arriving
    // mid-run would repaint the pane and swap the CLI. One year in seconds
    // keeps the check quiet while staying inside the launcher's own numeric
    // guard (a non-numeric value also disables it, but undocumented).
    // Muse has one user-level settings.json and loads every MCP server in it.
    // Point only this Muse process at its instance-scoped copy; otherwise two
    // fleet instances both see both socket-bearing MCP tools.
    // M-5697: keep Muse's session host in-process (`MUSE_EXPERIMENTAL_TUI_SESSION_PROCESS=off`)
    // instead of spawning a detached `setsid()` `muse serve` process outside the tmux pane's PGID,
    // which otherwise survived SIGKILL and kept `.session.lock` held across restarts (verified on
    // Muse 1.5.5: `tui_msp_client` stays active with zero warnings, and lock releases immediately).
    let cmd = `XDG_CONFIG_HOME=${shellQuote(this.isolatedXdgConfigHome())} MUSE_UPDATE_INTERVAL_SECONDS=31536000 MUSE_EXPERIMENTAL_TUI_SESSION_PROCESS=off ${this.binaryPath}`;

    // The daemon may prepare a localhost-only usage relay before spawning Muse.
    // If relay preparation fails this remains unset and Muse connects directly;
    // usage must never become a prerequisite for a working conversation.
    if (config.museBaseUrl) cmd += ` --base-url ${shellQuote(config.museBaseUrl)}`;

    // Verified: `--disable-approval` on its own leaves the session parked on
    // "Do you trust this workspace?" forever. Trust is a separate axis, so both
    // flags are needed to reach the prompt unattended.
    //
    // NOT `--yolo`: that disables approval, trust AND the OS sandbox. The
    // sandbox was measured to permit what an agent actually needs — writes in
    // the workspace and to the temp dir, and outbound network through the proxy
    // (curl to example.com returned 200) — so there is nothing to buy by
    // switching it off, and a sandboxed shell is worth keeping.
    if (config.skipPermissions !== false) cmd += " --disable-approval --trust-workspace";

    if (config.model) {
      const model = validateModel(config.model);
      warnIfModelMismatch("muse", model);
      cmd += ` --model ${shellQuote(model)}`;
    }
    // muse accepts none|minimal|low|medium|high|xhigh|max|ultra; AgEnD's levels
    // are a subset, so whatever the fleet holds is passed through unchanged.
    if (config.effort) cmd += ` --reasoning-effort ${shellQuote(config.effort)}`;

    // Resume is a SUBCOMMAND, and root options may sit on either side of it
    // (stated in `muse resume --help`, and verified: root flags + `resume <id>`
    // launched into the prior conversation with the model flag applied).
    // `resume --last` is workspace-scoped and would silently adopt a session the
    // user started by hand in the same directory, so we resume the id we
    // persisted and nothing else.
    if (!config.skipResume) {
      const sid = this.storedSessionId();
      if (sid) { this.launchedSessionId = sid; cmd += ` resume ${sid}`; this.launchResumes = true; }
    }
    return cmd;
  }

  /** The daemon's persisted session id (written from getSessionId()), for resume. */
  private storedSessionId(): string | null {
    try {
      const sid = readFileSync(join(this.instanceDir, "session-id"), "utf-8").trim();
      return SESSION_ID_RE.test(sid) ? sid : null;
    } catch { return null; }
  }

  /**
   * Per-instance MCP key. Keep tool names stable across the shared-settings
   * migration; a non-ASCII instance name becomes an ASCII slug plus a hash.
   */
  private mcpKey(mcpName: string, instanceName: string): string {
    const ascii = instanceName.replace(/[^\x20-\x7E]/g, "");
    if (ascii === instanceName) return `agend-${mcpName}-${instanceName}`;
    const slug = ascii.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
    const hash = createHash("md5").update(instanceName).digest("hex").slice(0, 8);
    return slug ? `agend-${mcpName}-${slug}-${hash}` : `agend-${mcpName}-${hash}`;
  }

  private isolatedXdgConfigHome(): string {
    return join(this.instanceDir, "muse-xdg");
  }

  /** Muse's per-process settings location after buildCommand sets XDG_CONFIG_HOME. */
  private settingsPath(): string {
    return join(this.isolatedXdgConfigHome(), "muse", "settings.json");
  }

  private sharedSettingsPath(): string {
    return join(this.sharedXdgConfigHome, "muse", "settings.json");
  }

  private mirrorSharedConfigEntries(sourceDir: string, isolatedDir: string, excluded: Set<string>): void {
    for (const name of readdirSync(sourceDir)) {
      if (excluded.has(name)) continue;
      const link = join(isolatedDir, name);
      try {
        lstatSync(link);
        continue; // Keep any per-instance file Muse already created.
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
      }
      symlinkSync(join(sourceDir, name), link);
    }
  }

  /** Preserve the user's login while keeping Muse's MCP settings per instance. */
  private linkSharedAuth(): void {
    const sharedMuseDir = join(this.sharedXdgConfigHome, "muse");
    const isolatedXdgHome = this.isolatedXdgConfigHome();
    const isolatedMuseDir = join(isolatedXdgHome, "muse");
    mkdirSync(sharedMuseDir, { recursive: true, mode: 0o700 });
    mkdirSync(isolatedXdgHome, { recursive: true, mode: 0o700 });
    mkdirSync(isolatedMuseDir, { recursive: true, mode: 0o700 });
    chmodSync(isolatedXdgHome, 0o700);
    chmodSync(isolatedMuseDir, 0o700);
    // XDG_CONFIG_HOME also affects tools run by Muse. Mirror unrelated XDG and
    // Muse config entries, while owning only settings.json in this instance.
    this.mirrorSharedConfigEntries(this.sharedXdgConfigHome, isolatedXdgHome, new Set(["muse"]));
    this.mirrorSharedConfigEntries(sharedMuseDir, isolatedMuseDir, new Set(["settings.json", "auth.json", ".auth.json.lock"]));
    // Muse uses a lock beside auth.json. Both symlinks must point at the same
    // shared files so login/refresh from two instances remains serialized.
    for (const name of ["auth.json", ".auth.json.lock"]) {
      const target = join(sharedMuseDir, name);
      const link = join(isolatedMuseDir, name);
      try {
        const st = lstatSync(link);
        if (st.isSymbolicLink() && readlinkSync(link) === target) continue;
        throw new Error(`Muse auth path is already occupied: ${link}`);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
      }
      symlinkSync(target, link);
    }
  }

  /** S-341: the person's servers writeConfig left out of this launch's settings. */
  private connectorsOnlyLeftOut: string[] = [];
  /**
   * S-341 "Only AgEnD connectors": writeConfig keeps the person's own servers out of this instance's settings; Muse
   * also loads a trusted project's `.mcp.json` and plugin servers, so ask Muse itself, with this launch's settings and
   * folder, what it would load (`muse mcp list --json`). Anything else that is on is named ("partly"): AgEnD has no way
   * to switch those off for one launch yet. A list that cannot be read is "not verified", never a failed launch.
   */
  async checkOnlyAgendConnectors(config: CliBackendConfig, cwd: string): Promise<ConnectorsOnlyStatus> {
    // AgEnD's servers under the keys writeConfig gives them in Muse's settings.
    const ours = new Set(Object.keys(config.mcpServers).map(name => this.mcpKey(name, config.instanceName)));
    let listed: ReturnType<typeof museListedServers> = null;
    try {
      const { stdout } = await promisify(execFile)(this.binaryPath, ["mcp", "list", "--json"], {
        cwd, env: { ...process.env, XDG_CONFIG_HOME: this.isolatedXdgConfigHome(), MUSE_UPDATE_INTERVAL_SECONDS: "31536000" },
        timeout: CONNECTORS_ONLY_LIST_TIMEOUT_MS, maxBuffer: 4 * 1024 * 1024,
      });
      listed = museListedServers(String(stdout));
    } catch { listed = null; }
    if (!listed) return connectorsOnlyStatus("muse", "not-verified", { detail: "AgEnD could not read Muse's server list at this launch.", leftOut: this.connectorsOnlyLeftOut });
    const still = listed.enabled.filter(entry => !ours.has(entry.name));
    return still.length
      ? connectorsOnlyStatus("muse", "partly", { stillLoads: still.map(entry => entry.name), leftOut: this.connectorsOnlyLeftOut,
        detail: `from ${[...new Set(still.map(entry => entry.source === "project" ? "this folder's .mcp.json" : entry.source))].join(", ")}` })
      : connectorsOnlyStatus("muse", "active", { leftOut: this.connectorsOnlyLeftOut });
  }

  writeConfig(config: CliBackendConfig): void {
    this.workingDirectory = config.workingDirectory;
    this.lastInstanceName = config.instanceName;

    // Muse reads every MCP entry in its single XDG settings.json; namespacing
    // keys inside a shared file still exposes all sibling instances' tools to
    // every Muse process. Copy the user's ordinary settings into this instance's
    // XDG home, excluding all AgEnD MCP entries, then add only this socket.
    this.linkSharedAuth();
    const settingsPath = this.settingsPath();
    let root: Record<string, unknown> = {};
    try { root = JSON.parse(readFileSync(this.sharedSettingsPath(), "utf-8")); } catch { /* new file */ }
    if (typeof root.schema_version !== "number") root.schema_version = 1;

    const servers = { ...((root.mcpServers ?? {}) as Record<string, unknown>) };
    for (const key of Object.keys(servers)) {
      if (key === "agend" || key.startsWith("agend-")) delete servers[key];
    }
    // S-341 "Only AgEnD connectors": none of the person's own servers in this instance's settings.
    this.connectorsOnlyLeftOut = [];
    if (config.onlyAgendConnectors) {
      this.connectorsOnlyLeftOut = Object.keys(servers);
      for (const key of Object.keys(servers)) delete servers[key];
    }

    for (const [name, entry] of Object.entries(config.mcpServers)) {
      const allEnv = { ...entry.env, AGEND_INSTANCE_NAME: config.instanceName };

      // Same wrapper as grok/kiro. Two jobs: export the env explicitly rather
      // than trusting the CLI to forward the entry's `env` block, and wait for
      // the IPC socket to exist — a server that starts first would fail to
      // connect and every fleet tool (reply/react/…) would be dead for the run.
      const wrapperPath = join(this.instanceDir, `mcp-wrapper-${name}.sh`);
      const envExports = Object.entries(allEnv)
        .map(([k, v]) => `export ${k}='${String(v).replace(/'/g, "'\\''")}'`)
        .join("\n");
      // 0o700: the wrapper inlines sensitive env (tokens, socket paths).
      writeFileSync(
        wrapperPath,
        `#!/bin/bash\n${envExports}\n# Wait for IPC socket to be ready (up to 10s)\nfor i in $(seq 1 20); do [ -S "$AGEND_SOCKET_PATH" ] && break; sleep 0.5; done\nexec ${[entry.command, ...entry.args].map(shellQuote).join(" ")}\n`,
        { mode: 0o700 },
      );
      chmodSync(wrapperPath, 0o700);

      // Entry shape per muse's own documentation: type/command/args/env/mode.
      // "optional" so a server that fails to start degrades the session instead
      // of stopping it.
      servers[this.mcpKey(name, config.instanceName)] = {
        type: "stdio",
        command: wrapperPath,
        args: [],
        mode: "optional",
      };
    }
    root.mcpServers = servers;
    const temporaryPath = `${settingsPath}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
    try {
      writeFileSync(temporaryPath, JSON.stringify(root, null, 2), { mode: 0o600, flag: "wx" });
      renameSync(temporaryPath, settingsPath);
      chmodSync(settingsPath, 0o600);
    } finally {
      try { unlinkSync(temporaryPath); } catch { /* renamed or write failed */ }
    }

    // `muse init` scaffolds AGENTS.md and the binary reads it as project rules,
    // the same convention as codex and grok. Additive + idempotent via marker.
    if (config.instructions) {
      try {
        appendWithMarker(join(config.workingDirectory, "AGENTS.md"), config.instanceName, config.instructions);
      } catch { /* best effort */ }
    }
  }

  requiresDeliveryEnterRetry(): boolean {
    // Measured, not inferred. An Enter that arrives in the same keystroke burst
    // as the text is taken as a NEWLINE: `tmux send-keys "probe N" Enter`
    // failed to submit three times out of three, and the drafts stacked up in
    // the input box —
    //
    //   ❯ probe 1
    //     probe 2
    //     probe 3
    //
    // The damage is not a lost message but a merged one: the next Enter submits
    // the whole draft as a single turn. The daemon's waitForPasteSettle already
    // opens the gap muse needs (a paste followed by Enter a second later
    // submitted every time, including mid-turn), so this is insurance against
    // the case where the settle wait is blind and falls back to a fixed delay.
    //
    // Safe on every delivery, both preconditions verified live: a bare Enter is
    // a no-op at an empty idle prompt, and a no-op mid-turn with empty input.
    return true;
  }

  signInScreenActive(pane: string): boolean {
    return museLoginScreenActive(pane);
  }

  /**
   * M-5697: before launching `muse resume <sid>`, wait boundedly if `.session.lock` is momentarily held by a dying
   * session host from a rapid restart or upgrade. Never kills external/human processes and never drops `session-id`.
   */
  async prepareLaunch(config: CliBackendConfig): Promise<void> {
    this.workingDirectory = config.workingDirectory;
    this.lastInstanceName = config.instanceName;
    if (config.skipResume) return;
    const sid = this.storedSessionId();
    if (!sid) return;
    const lockPath = museSessionLockPath(sid);
    if (!lockPath) return;
    await waitForMuseSessionLockRelease(lockPath, { timeoutMs: 5_000, pollMs: 250 });
  }

  /**
   * M-5697: after the tmux window exits, cleanly stop any detached `muse serve` session host owned by THIS exact
   * instance (proven by both `AGEND_INSTANCE_NAME` and isolated `XDG_CONFIG_HOME`) and wait boundedly for its
   * `.session.lock` to release so an immediate restart never races it. Never touches a human's Muse window.
   */
  async afterStop(): Promise<void> {
    const ownedPids = this.lastInstanceName
      ? findOwnedMuseServePids(this.lastInstanceName, this.isolatedXdgConfigHome())
      : [];
    for (const pid of ownedPids) {
      try { process.kill(pid, "SIGTERM"); } catch { /* already gone */ }
    }
    if (ownedPids.length > 0) {
      const deadline = Date.now() + 5_000;
      while (Date.now() < deadline) {
        const stillAlive = ownedPids.some(pid => {
          try { process.kill(pid, 0); return true; } catch { return false; }
        });
        if (!stillAlive) break;
        await new Promise(r => setTimeout(r, 200));
      }
    }
    const sid = this.storedSessionId();
    const lockPath = sid ? museSessionLockPath(sid) : null;
    if (lockPath) {
      await waitForMuseSessionLockRelease(lockPath, { timeoutMs: ownedPids.length > 0 ? 5_000 : 3_000, pollMs: 200 });
    }
  }

  getReadyPattern(): RegExp {
    // M-5697: require the `❯` prompt row, NOT `Muse Code <version>` — Muse 1.5.5 prints the splash banner during
    // loading spinners (`Restoring conversation` / `Validating session data` / `Preparing workspace`), before opening
    // the session or falling back to the resume picker.
    return /^[ \t]*❯/m;
  }

  /** M-5697: Muse startup/resume loading spinners while no live `❯` composer is on screen. */
  getInputUnavailableTransients(): InputUnavailableTransient[] {
    return [{
      pattern: MUSE_STARTUP_LOADING,
      description: "Muse startup/resume loading in progress",
      isActive: museStartupLoadingActive,
    }];
  }

  /** M-5697: idle delivery requires the live `❯` composer between separators above the status footer (never a picker or splash). */
  idleComposerReady(pane: string): boolean {
    return museInputBox(pane, this.getBusyPattern(), this.placeholderDebug) !== null && !this.getBusyPattern().test(pane);
  }

  /**
   * The working line, which is on screen only while muse is generating.
   *
   * Required for the same reason grok and claude-code needed one: the input box
   * (and therefore `❯`) stays visible the whole time muse works, so the ready
   * pattern is effectively constant-true and the instance would never be seen
   * as busy — no hang detection, and a frozen CLI reported as idle.
   *
   * Sampled from a live run. The phase word changes (`Thinking`, `Working`,
   * `Double checking`) and the leading glyph cycles (◇ ◆ ◈), so neither is the
   * anchor. Muse 1.5.4 can show the exact initial row
   * `◆ Thinking (esc to interrupt)` before it paints the timer. Match that
   * whole row only. Later frames have an interrupt hint beside the timer:
   *
   *   ◇ Thinking (2s · esc to interrupt)
   *   ◆ Double checking (4s · esc to interrupt)
   *   ◈ Calling tools (1m 31s · esc to interrupt)
   *
   * The timer grows units: past a minute it reads `1m 31s` (#1045). Matching
   * seconds only let every turn longer than a minute read as not busy — 87
   * of the 196 working rows in a real muse log — so the idle proof passed
   * mid-turn and idle-edge actions (a deferred pause's `/quit`, #1042) fired.
   *
   * Anchoring on the glyph would be wrong in a way that matters: completed
   * output lines start with `◆ ` too (`◆ Panes split the dark screen`), so a
   * glyph-anchored pattern would pin a finished instance in `working` forever.
   */
  getBusyPattern(): RegExp {
    return MUSE_BUSY;
  }

  /**
   * Structural proof that muse's TUI is parked at its idle input prompt.
   *
   * Muse's status bar (`model · effort · cwd · ...`) redraws periodically even
   * when the session is fully idle. Without this method `canProvePeriodicIdle`
   * stays false in the daemon, so every status-bar repaint triggers a plain
   * `recordOutput()` call, resetting the silence debounce and leaving the
   * instance stuck in `working` forever (no auto-pause, cancel never retires,
   * delegate_task times out on the readiness gate).
   *
   * The idle layout, last four non-blank rows:
   *   ─────────────────────────────  (separator)
   *   ❯                             (empty input box — no user text after it)
   *   ─────────────────────────────  (separator)
   *     model · effort · cwd        (status bar)
   *
   * Muse draws inline, so until the transcript fills the window tmux pads the
   * capture with blank rows BELOW the status bar (live muse 1.4.0 at 120x36,
   * 2026-09-28: six of them). Counting those as "bottom rows" pushed the prompt
   * out of the old fixed 8-row window, so a freshly restarted, idle muse could
   * never prove it was idle and stayed `working` until the transcript grew
   * (#958). The proof is therefore anchored to the last non-blank rows: the
   * live input box must END the capture, which also means a `❯ / ───` pair
   * sitting in scrollback can never qualify.
   *
   * Per the CliBackend contract, this method must be a strong structural proof:
   * false positives can retire Cancel and admit a new delivery into a busy CLI.
   * A working pane shows `◇ Thinking (2s · esc to interrupt)` in the rows
   * immediately above the top separator; checking those rows with getBusyPattern()
   * returns false for working panes, matching the codex implementation's approach.
   *
   * Note: `canProvePeriodicIdle` in the daemon is set by the *presence* of this
   * method (`!!this.backend?.isPeriodicRedrawIdlePane`), not its return value —
   * so returning false for working panes only resets the confirmation count and
   * keeps it working; it does not disable the periodic-idle path.
   */
  isPeriodicRedrawIdlePane(pane: string): boolean {
    const rows = pane.replace(/\r/g, "").split("\n");
    while (rows.length && !stripSgr(rows[rows.length - 1]!).trim()) rows.pop();
    return museFreeComposerLayout(rows, this.getBusyPattern());
  }

  getErrorPatterns(): ErrorPattern[] {
    // NOTE: an Escape-interrupted run prints "interrupting run" in the status
    // bar. That is normal user-initiated behaviour, not an error — nothing here
    // matches it, and nothing that does should be added.
    return [
      { pattern: /rate.?limit|too many requests|\b429\b/i, type: "rate_limit", action: "failover", message: "Muse rate limit reached" },
      // Muse's own sign-in failures, and only as muse prints them (#1042). The
      // scan reads the whole pane, transcript included, so a fragment such as
      // `401`, "unauthorized", "Not logged in" or "run `muse login`" also
      // matches a diff row (muse numbers them: editing line 401 paused the
      // instance and /quit it mid-task) or the conversation. Muse has no
      // token-free auth check to overrule a false hit. So: whole muse
      // sentences (1.4.1 binary; the API-key one observed live), on a row that
      // is not one of the transcript's own: ❯ user, ◆ assistant, or a numbered
      // diff row (`401 +`, `582 -`, `25  ` context) — an edit to a file that
      // holds these sentences, this one included, shows them there.
      {
        pattern: new RegExp("^(?![ \\t]*(?:[❯◆]|\\d+ [+\\- ]))[^\\n]*(?:"
          + "still unauthorized after a token refresh; run `muse login` again"
          + "|your saved login is no longer valid\\. Log in again or use a different account"
          + "|your API key from META_API_KEY was rejected"
          + "|Not logged in\\. Run \\S+(?: \\S+)? again to log in"
          + "|Not logged in\\W+run /login to get started"
          + ")", "m"),
        type: "auth_error", action: "pause", message: "Muse authentication error",
      },
      { pattern: /quota|usage limit|out of credits/i, type: "quota", action: "notify", message: "Muse quota exhausted", notice: () => quotaLine("Muse", "quota") },
    ];
  }

  getStartupDialogs(): StartupDialog[] {
    return [
      MUSE_RESUME_PICKER_EMPTY_DIALOG,
      MUSE_RESUME_PICKER_DIALOG,
      // Workspace trust. `--trust-workspace` normally prevents this from ever
      // appearing; it is still handled because an instance configured with
      // skip_permissions: false gets neither flag and would otherwise hang
      // here forever. Verified layout: a two-row menu, option 1 preselected,
      // "Use Up/Down or 1/2, then Enter."
      {
        pattern: /Do you trust this workspace\?/,
        keys: ["1", "Enter"],
        description: "Muse workspace trust — choose 'Trust and continue'",
      },
      // Login is BLOCKING and cannot be auto-dismissed — the user has to
      // complete it. Empty keys mean the daemon sends nothing but keeps
      // treating the screen as not-ready, so a login page is never mistaken
      // for the idle prompt.
      {
        pattern: /muse login|Log in to (Meta|continue)|device code/i,
        keys: [],
        description: "Muse login — wait for the user to authenticate (no auto-dismiss)",
      },
      MUSE_LOGIN_MENU,
      {
        pattern: /Colors for your terminal's background/,
        // Only the initial, untouched picker between the two rules. A later
        // /theme menu, a quoted tip or an overlapping prompt must not get Esc.
        isActive: pane => {
          const rows = stripSgr(pane).trimEnd().replace(/\r/g, "").split("\n");
          const bottom = museBottomSeparator(rows);
          if (bottom < 0 || !museStatusFooter(rows, bottom, MUSE_BUSY)) return false;
          const top = rows.findIndex(row => MUSE_SEPARATOR.test(row));
          return top > 0
            && /^Muse Code \d+\.\d+\.\d+$/.test(rows.slice(0, top).join("\n").trim())
            && rows.slice(top + 1, bottom).map(row => row.trim()).filter(Boolean).join("\n") === [
              "Enter   send a message", "Esc     stop the model while it works",
              "/       open commands", "Ctrl+O  show tool output in full",
              "Colors for your terminal's background", "⟩ Match my terminal",
              "Dark", "Light", "↑↓ choose · Enter save · Esc skip",
            ].join("\n");
        },
        keys: ["Escape"],
        inputBlocked: true, // Recheck the picker under the pane write lock before sending Escape.
        description: "Muse first-run terminal colors — skip without saving a preference",
      },
    ];
  }

  getRuntimeDialogs(): RuntimeDialog[] {
    return [
      MUSE_LOGIN_MENU,
      MUSE_RESUME_PICKER_EMPTY_DIALOG,
      MUSE_RESUME_PICKER_DIALOG,
      {
        // #1715: never answered here. Enter would take the preselected allow
        // option, so the human must choose. The prompt replaces the input
        // box (no draft to clear, unlike #829); deliveries simply hold.
        pattern: MUSE_APPROVAL_PROMPT,
        isActive: museApprovalPromptActive,
        requestIdentity: museApprovalRequestIdentity,
        remoteCard: readMuseApprovalCard,
        interactionKind: "permission",
        keys: [],
        holdOnly: true,
        humanOnly: true,
        blocksDelivery: true,
        inputBlocked: true,
        description: "Muse approval prompt — waiting for a human choice, never auto-approving",
      },
      {
        // M-4822: muse 1.5.1's remote-host trust prompt. Never answered: Enter takes the preselected "Allow once",
        // which would let another machine's messages reach every app here. Deliveries hold; a person decides.
        pattern: MUSE_HOST_TRUST_PROMPT,
        isActive: museHostTrustActive,
        requestIdentity: museHostTrustIdentity,
        interactionKind: "permission",
        keys: [],
        holdOnly: true,
        blocksDelivery: true,
        inputBlocked: true,
        description: "Muse \"Trust this host?\" (remote host) — waiting for a human choice, never answered here",
      },
      {
        // M-4287: the agent's structured question. A delivery's Enter would answer it with the option under the cursor
        // and lose the message; a person answers it in the pane, or from the chat on its plainest page.
        pattern: MUSE_QUESTION_PATTERN,
        isActive: museQuestionActive,
        requestIdentity: museQuestionIdentity,
        remoteCard: readMuseQuestionCard,
        keys: [],
        holdOnly: true,
        blocksDelivery: true,
        inputBlocked: true,
        description: "Muse is asking a question — answer it in the instance pane",
      },
      {
        // #1716: never answered here. A delivery's Enter would pick
        // "Exit anyway"; the stop flow cancels it (Escape, then SIGTERM).
        // M-5670: chat offers Stay only (Escape); "Exit anyway" stays terminal-only.
        pattern: MUSE_LOCAL_WORK_QUIT,
        isActive: museLocalWorkQuitActive,
        remoteCard: readMuseLocalWorkQuitCard,
        keys: [],
        holdOnly: true,
        humanOnly: true,
        blocksDelivery: true,
        inputBlocked: true,
        description: "Muse \"Local work is still active\" quit menu — holding, never answering with Enter",
      },
      {
        // Last: the prompts above have their own holds. Never answered, whatever the launch: AgEnD starts muse with
        // --disable-approval, so an approval that still appears was asked for by a policy or by the person's settings.
        pattern: MUSE_ASK,
        isActive: pane => museAskActive(pane) && !museApprovalPromptActive(pane),
        requestIdentity: museAskIdentity,
        remoteCard: readMuseApprovalCard,
        interactionKind: "permission",
        keys: [],
        holdOnly: true,
        humanOnly: true,
        blocksDelivery: true,
        inputBlocked: true,
        description: "Muse is asking for permission — waiting for a person",
      },
    ];
  }

  getContextUsage(): number | null {
    // Muse reports context only inside `/status` ("98% left · 23.8K used /
    // 1008K"), not on the persistent status bar, so there is nothing a passive
    // reader can see between turns. Returning a stale or invented number would
    // be worse than none. The dashboard's pane fallback reads the same
    // `/status` CONTEXT row through parseMuseContextPercent (nothing else).
    return null;
  }

  // Muse usage is collected by the daemon-owned localhost relay in
  // muse-usage-relay.ts.  Keeping this backend free of direct Meta requests is
  // deliberate: the relay observes only response.subscription_usage frames and
  // the model conversation remains byte-for-byte transparent.

  getSessionId(): string | null {
    // Sessions live at ~/.local/share/muse/sessions/<YYYY>/<MM>/<DD>/<uuid>/,
    // filed by date rather than by workspace, so the workspace has to be read
    // out of each session's own log (`route_facts` names the cwd near the top).
    // Returns the most recently ACTIVE session started in this instance's
    // directory, which is what the daemon persists for resume.
    if (!this.workingDirectory) return null;
    try {
      const root = join(homedir(), ".local", "share", "muse", "sessions");
      let newestId: string | null = null;
      let newestMtime = -1;
      for (const sessionDir of museSessionDirs(root)) {
        const name = sessionDir.slice(sessionDir.lastIndexOf("/") + 1);
        if (!SESSION_ID_RE.test(name)) continue;
        const head = readFileHeadSync(join(sessionDir, "session.jsonl"), SESSION_HEAD_CHARS);
        if (head === null) continue;
        if (museSessionCwd(head) !== this.workingDirectory) continue;
        // Activity = latest inner-file mtime. The directory's own mtime does not
        // move when a log is appended, and is misleadingly recent for a session
        // that was only just created — it must not outrank a resumed older
        // session whose log was written to seconds ago.
        let activity = -1;
        try {
          for (const f of readdirSync(sessionDir)) {
            try { const m = statSync(join(sessionDir, f)).mtimeMs; if (m > activity) activity = m; } catch { /* skip */ }
          }
        } catch { /* unreadable */ }
        if (activity > newestMtime) { newestMtime = activity; newestId = name; }
      }
      return newestId;
    } catch { return null; }
  }

  // `/quit` is muse's own "quit when idle". The key chord is Ctrl+C pressed
  // TWICE ("Press Ctrl-C again to quit") — kept as the fallback, with the count
  // the TUI actually requires.
  getQuitCommand(): string | null { return "/quit"; }
  getQuitKey(): string { return "C-c"; }
  getQuitKeyPresses(): number { return 2; }

  /** #1716: `/quit` with a background task running stops at the "Local work is still active" menu. */
  quitBlockedByDialog(pane: string): boolean {
    return museLocalWorkQuitActive(pane);
  }

  /**
   * #1717: the terminals panel with a `running` task — the pause flow defers
   * an idle pause while this holds, so an AgEnD-initiated silent pause never
   * kills the user's running background work. Explicit stop/restart still
   * proceed via quitBlockedByDialog above.
   */
  backgroundWorkRunning(pane: string): boolean {
    return museBackgroundWorkActive(pane);
  }

  getCompactCommand(): string { return "/compact"; }
  getClearCommand(): string | null { return "/clear"; }

  /**
   * Escape, not Ctrl+C. Verified both ways on a live session: Escape mid-run
   * stops the run, removes the interrupted turn from the transcript and puts
   * that prompt's text back into the input box (muse 1.4.2, 2026-10-05: in the
   * same frame the busy line goes away), while Ctrl+C armed the quit
   * confirmation ("Press Ctrl-C again to quit"). Cancelling with C-c would
   * leave every instance one stray keypress from exiting. The restored text is
   * cleared before the next delivery (#829): see inputDraft.
   */
  getCancelKey(): string { return "Escape"; }

  /**
   * #1217: muse 1.4.2 on `resume <id>` for a session it does not have (verified
   * live on a private socket): `retained session not found: session <id> has
   * no saved log`, then exit 1.
   */
  resumeMissingPattern(): RegExp {
    return /retained session not found: session \S+ has no saved log/;
  }

  /**
   * Production wires the daemon logger; tests inject a spy. Passing nothing
   * clears this backend's hook. "Once" is per unique (text, sgr) on this
   * backend so pane polls do not flood, and another Muse instance cannot
   * steal the logger or reset the once-set.
   */
  setPlaceholderDebug(log?: (rec: MusePlaceholderDebugRec) => void): void {
    if (!log) {
      this.placeholderDebug = undefined;
      return;
    }
    this.placeholderDebug = { log, logged: this.placeholderDebug?.logged ?? new Set() };
  }

  /**
   * M-4323: a message pasted + Entered while a run is active goes into muse's queue ("◆ Queued input"), and muse takes it
   * into that run at its next model step — measured offline on 1.4.28: 1–8 s after the Enter, once each, also two queued within one step, and a
   * bare Enter after it changes nothing. The same semantics as Claude Code's queue (#1169, taken at the tool boundary),
   * so a delivery no longer waits for the end of a run that can last half an hour. Proven on the box (readInputRow).
   */
  supportsQueuedInput(): boolean {
    return true;
  }

  /** M-4323: the live box, read structurally (readMuseInputBox): text, collapsed pastes and the queue above it. */
  readInputRow(pane: string): InputBox | null {
    return readMuseInputBox(pane, this.getBusyPattern(), this.placeholderDebug);
  }

  /** #5068: the delivery markers that open muse's queue entries — this delivery shown as taken into the queue. */
  readTakenMarkers(pane: string): string[] {
    return readMuseTakenMarkers(pane, this.getBusyPattern());
  }

  /** #5068: `shown` is exactly this paste: the same text (line breaks and wrapping as spaces); never a collapsed label. */
  pasteShownAs(pasted: string, shown: string): boolean {
    return museShowsPaste(pasted, shown);
  }

  /** #5068: a paste muse would collapse is never handed into a busy queue (its label is only a length). */
  busyHandOffShowsWhole(text: string): boolean {
    return museShowsWhole(text);
  }

  /** #5068: the one Enter would carry a draft into the queue with the paste: hand off only into an empty box. */
  busyHandOffNeedsEmptyBox(): boolean {
    return true;
  }

  /** The live input box (#829): no rows when empty, null when the bottom of the screen is not muse's layout. */
  inputDraft(pane: string): InputDraft | null {
    return museInputBox(pane, this.getBusyPattern(), this.placeholderDebug);
  }

  inputDraftShows(draft: InputDraft, text: string): boolean {
    return museDraftShows(draft.rows, draft.width, text);
  }

  /**
   * One line per round, from either end (live, muse 1.4.2 keymap: ctrl+u is
   * delete-start, ctrl+k delete-end): the cursor's line is emptied — all of
   * its rows when it wraps — then joined to the line before it (Backspace) or
   * pulls up the line after it (Delete). Verified on a live four-line draft
   * with the cursor at its end and at its start, on wrapped lines, and on a
   * collapsed `[Pasted Content N chars]` row; extra rounds on an empty box
   * change nothing. Never C-c: that arms muse's quit.
   */
  getClearInputKeys(): readonly string[] { return ["C-u", "C-k", "BSpace", "DC"]; }

  // `/effort` is in the TUI command list, so a level change needs no restart.
  getEffortStrategy(): "runtime" | "restart" | "unsupported" { return EFFORT_CAPABILITIES["muse"].strategy; }
  // muse also accepts none|minimal|ultra, which AgEnD has no level for; the
  // canonical five map straight through.
  getEffortLevels(): string[] { return [...EFFORT_CAPABILITIES["muse"].levels]; }

  // `/model` opens an arrow-key picker, not a one-shot command → restart.
  getModelSwitchStrategy(): "runtime" | "restart" { return "restart"; }

  async listModels(): Promise<ModelOption[]> {
    // muse has no models subcommand (the command table is: resume, exec,
    // config, export, trace, skills, plugins, sandbox, schema, serve,
    // session-message, mcp, auth, login, logout, init). The live `/model`
    // picker reads the provider catalog muse caches on disk (#1796), so this
    // reads the same files — bounded and best-effort, falling back to the
    // last known set when the cache is missing or unreadable.
    return readMuseModelCatalog();
  }

  async probeCLIEnv() {
    const { probeCliVersion } = await import("./types.js");
    // The selected model is the one thing muse persists where we can read it.
    let currentModel: string | undefined;
    try {
      const settings = JSON.parse(readFileSync(
        existsSync(this.settingsPath()) ? this.settingsPath() : this.sharedSettingsPath(),
        "utf-8",
      ));
      if (typeof settings.model === "string") currentModel = settings.model;
    } catch { /* best effort */ }
    return {
      version: probeCliVersion(this.binaryPath, {
        ...process.env,
        // The launcher checks for and may install updates on startup. A
        // diagnostic version probe should not trigger that updater.
        MUSE_UPDATE_INTERVAL_SECONDS: "31536000",
      }),
      models: await this.listModels(),
      currentModel,
    };
  }

  cleanup(config: CliBackendConfig): void {
    try {
      const settingsPath = this.settingsPath();
      const root = JSON.parse(readFileSync(settingsPath, "utf-8"));
      if (root.mcpServers) {
        for (const name of Object.keys(config.mcpServers)) {
          delete root.mcpServers[this.mcpKey(name, config.instanceName)];
        }
        writeFileSync(settingsPath, JSON.stringify(root, null, 2), { mode: 0o600 });
        chmodSync(settingsPath, 0o600);
      }
    } catch { /* best effort */ }

    try {
      removeMarker(join(config.workingDirectory, "AGENTS.md"), config.instanceName);
    } catch { /* best effort */ }
  }
}

/** Every `<year>/<month>/<day>/<uuid>` directory under the session store. */
export function museSessionDirs(root: string): string[] {
  const out: string[] = [];
  const children = (dir: string): string[] => {
    try { return readdirSync(dir); } catch { return []; }
  };
  for (const year of children(root)) {
    if (!/^\d{4}$/.test(year)) continue;
    for (const month of children(join(root, year))) {
      for (const day of children(join(root, year, month))) {
        for (const session of children(join(root, year, month, day))) {
          out.push(join(root, year, month, day, session));
        }
      }
    }
  }
  return out;
}
