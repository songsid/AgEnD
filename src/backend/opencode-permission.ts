import { createHash } from "node:crypto";
import { execFile } from "../child-process.js";
import { statSync } from "node:fs";
import { promisify } from "node:util";
import type { RemoteCardOption, RemoteQuestionCard } from "./types.js";

/**
 * How AgEnD keeps OpenCode's permission prompts out of an instance's way.
 *
 * OpenCode asks before it touches a path outside the project (`external_directory`), reads a
 * `.env` file, loops on a failing tool, or does whatever the user's own config marks `ask`.
 * Every other backend AgEnD runs is started with its skip-permissions switch; OpenCode had none,
 * so a read of `/tmp/x.jpg` parked the instance on "Access external directory /tmp" until a human
 * answered (#opencode-permissions). Two layers, from the source outwards:
 *
 *   1. at launch: `--auto` (OpenCode answers every ask "once" itself; an explicit `deny` still
 *      denies) when the binary's own `--help` lists it. An older OpenCode gets NOTHING: its only
 *      launch-time form, the `OPENCODE_PERMISSION` env, is merged over the user's own config and
 *      overrides their `deny` (and replaces an env they already set), so the prompt is left to 2.;
 *   2. if a prompt still appears: the runtime dialogs below answer it with **Allow once** (a single
 *      Enter — nothing is remembered) and hold delivery while it is on screen.
 *
 * With `skipPermissions: false` neither layer applies: the prompt is held for a person (M-5231).
 *
 * Panes verified against real OpenCode 1.16.2 / 1.17.20 / 1.18.34 (tests/fixtures/opencode-*).
 */

/** `--help` rows look like `      --auto          auto-approve …` (yargs, with an optional short alias first). */
export function helpAdvertisesAutoFlag(help: string): boolean {
  return /^\s*(?:-[A-Za-z0-9],\s*)?--auto(?:[ =<,]|$)/m.test(help);
}

/**
 * The OpenCode CLI's own help, complete enough to be believed about what it LACKS: the banner, the
 * Options section, and the TUI flags every version has. A truncated or foreign output proves nothing
 * (banner only, an empty Options section, `--help` alone), and "no --auto" must not be learned from it.
 */
export function looksLikeOpencodeHelp(help: string): boolean {
  if (!/^\s*opencode \[project\]/m.test(help)) return false;
  const options = help.split(/^Options:\s*$/m)[1];
  if (options === undefined) return false;
  return ["help", "version", "model", "continue", "session", "prompt", "agent"]
    .every(flag => new RegExp(`^\\s*(?:-[A-Za-z0-9],\\s*)?--${flag}(?:[ =<,]|$)`, "m").test(options));
}

export type OpencodeAutoSupport = "yes" | "no" | "unknown";

export type OpencodeHelpRunner = (binaryPath: string) => Promise<string>;

const runHelp: OpencodeHelpRunner = async binaryPath => {
  const { stdout } = await promisify(execFile)(binaryPath, ["--help"], {
    encoding: "utf-8",
    timeout: 5_000,
    env: { ...process.env, OPENCODE_DISABLE_AUTOUPDATE: "1" },
  });
  return stdout;
};

/** A probe that could not answer is retried after this long (a loaded host, a binary being replaced). */
const UNKNOWN_TTL_MS = 60_000;

interface CachedSupport { support: OpencodeAutoSupport; probedAt: number }
const cache = new Map<string, CachedSupport>();
const inFlight = new Map<string, Promise<OpencodeAutoSupport>>();

/** Keyed by the binary's identity, so an upgrade in place is probed again and nothing else is. */
function binaryKey(binaryPath: string): string {
  try {
    const stat = statSync(binaryPath);
    return `${binaryPath}\0${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeMs}`;
  } catch {
    return `${binaryPath}\0unavailable`;
  }
}

/** What the last probe of this very binary found, without running anything. */
export function cachedOpencodeAutoSupport(binaryPath: string): OpencodeAutoSupport {
  const hit = cache.get(binaryKey(binaryPath));
  if (!hit) return "unknown";
  if (hit.support === "unknown" && Date.now() - hit.probedAt >= UNKNOWN_TTL_MS) return "unknown";
  return hit.support;
}

/**
 * Ask the binary, once per binary generation (single-flight, cached): does its TUI take `--auto`?
 * Asynchronous on purpose — a launch must not fork on the fleet's event loop. Never rejects.
 */
export function probeOpencodeAutoSupport(binaryPath: string, run: OpencodeHelpRunner = runHelp): Promise<OpencodeAutoSupport> {
  const key = binaryKey(binaryPath);
  const hit = cache.get(key);
  if (hit && (hit.support !== "unknown" || Date.now() - hit.probedAt < UNKNOWN_TTL_MS)) return Promise.resolve(hit.support);
  const running = inFlight.get(key);
  if (running) return running;
  const probe = run(binaryPath).then((help): OpencodeAutoSupport => {
    if (!looksLikeOpencodeHelp(help)) return "unknown";
    return helpAdvertisesAutoFlag(help) ? "yes" : "no";
  }, (): OpencodeAutoSupport => "unknown").then(support => {
    cache.set(key, { support, probedAt: Date.now() });
    return support;
  }).finally(() => { inFlight.delete(key); });
  inFlight.set(key, probe);
  return probe;
}

/** Test seam. */
export function resetOpencodeAutoSupportCacheForTests(): void {
  cache.clear();
  inFlight.clear();
}

// ── the prompts, as the pane shows them ──────────────────────────────────────

/** Idle prompt, or the busy composer's footer: the composer is the CURRENT region, so no dialog is. */
const COMPOSER = /Ask anything|ctrl\+p commands|\besc\s+(?:again\s+to\s+)?interrupt/i;
/** The dialog's left bar. Every line of a real dialog, from its header to its option row, carries it. */
const BAR = /^\s*[┃│|]/;
const HINT_INLINE = /⇆ select {2,}enter confirm/;
const HINT_LINE = /^(?:ctrl\+f fullscreen {2,})?⇆ select {2,}enter confirm$/;

function barBody(line: string): string {
  return line.replace(/^\s*[┃│|]?\s*/, "").trimEnd();
}

/**
 * A live OpenCode dialog is one bordered block at the BOTTOM of the pane (the option row is the last
 * thing on screen but a few status lines), in this order:
 *
 *     ┃  △ <header>                                  ← the whole line, nothing after the title
 *     ┃  …body…
 *     ┃   <option row>  [ctrl+f fullscreen]  ⇆ select  enter confirm   ← or the hints on the next line
 *     ┃                                  • OpenCode x.y.z                (at most a few status lines)
 *
 * Each piece is anchored to a whole line, not looked for as a substring, and the composer (idle
 * prompt, or the busy footer) must NOT be on screen below it: a transcript that quotes the prompt,
 * an agent explaining it, a draft in the composer, a pasted pane — all have the composer under
 * them, or no dialog hints on the option row, or the pieces out of order.
 */
function liveDialogBlock(pane: string, header: RegExp, optionRow: RegExp): string[] | null {
  const lines = pane.split("\n").filter(line => line.trim() !== "").slice(-40);
  let row = -1;
  for (let i = lines.length - 1; i >= 0; i--) {
    if (optionRow.test(barBody(lines[i]!))) { row = i; break; }
  }
  if (row < 0) return null;
  // Bar-only spacer lines (the 60-column layout wraps the hints under a blank one) carry nothing.
  const below = lines.slice(row + 1).filter(line => barBody(line) !== "");
  if (below.length > 4 || below.some(line => COMPOSER.test(line))) return null;
  const hintsHere = HINT_INLINE.test(lines[row]!);
  const hintsNext = below.length > 0 && HINT_LINE.test(barBody(below[0]!));
  if (!hintsHere && !hintsNext) return null;
  let top = -1;
  for (let i = row - 1; i >= 0; i--) {
    if (header.test(barBody(lines[i]!))) { top = i; break; }
  }
  if (top < 0) return null;
  const block = lines.slice(top, row + 1);
  return block.every(line => BAR.test(line)) ? block : null;
}

function liveDialog(pane: string, header: RegExp, optionRow: RegExp): boolean {
  return liveDialogBlock(pane, header, optionRow) !== null;
}

const PERMISSION_HEADER = /^△ Permission required$/;
const PERMISSION_OPTIONS = /^Allow once {2,}Allow always {2,}Reject(?: {2,}\S.*)?$/;
const ALWAYS_HEADER = /^△ Always allow$/;
const ALWAYS_OPTIONS = /^Confirm {2,}Cancel(?: {2,}\S.*)?$/;

/** The permission prompt: `△ Permission required` … `Allow once   Allow always   Reject`. */
export function opencodePermissionPromptActive(pane: string): boolean {
  return liveDialog(pane, PERMISSION_HEADER, PERMISSION_OPTIONS);
}

/** The second page behind "Allow always": `△ Always allow` … `Confirm   Cancel`. */
export function opencodeAlwaysConfirmActive(pane: string): boolean {
  return liveDialog(pane, ALWAYS_HEADER, ALWAYS_OPTIONS);
}

/**
 * WHICH request the permission prompt is showing: its bordered block from the header to the option row, verbatim
 * (the kind of access, the path / command / patterns). Whatever ticks outside that block — the status line under
 * it, a spinner above it — is not part of it. null when no prompt is live.
 */
export function opencodePermissionRequest(pane: string): string | null {
  return liveDialogBlock(pane, PERMISSION_HEADER, PERMISSION_OPTIONS)?.join("\n") ?? null;
}

/** The same for the "Always allow" page (the patterns it would remember). */
export function opencodeAlwaysRequest(pane: string): string | null {
  return liveDialogBlock(pane, ALWAYS_HEADER, ALWAYS_OPTIONS)?.join("\n") ?? null;
}

// ── M-5670: ANSI-styled remoteCard readers for OpenCode 1 & OpenCode 2 ───────

const STYLED_PANE_MAX = 262_144;
const PLAIN_PANE_MAX = 65_536;
/** OpenCode 2.5.1 sets maxHeight: 15 on its permission prompt box and clips taller bodies silently (no ellipsis/scrollbar). */
const OPENCODE_DIALOG_MAX_UNCLIPPED_HEIGHT = 15;
const OPENCODE_MIN_CARD_WIDTH = 40;
const OPENCODE_FOOTER_RIGHT_PAD_MAX = 4;
const OPENCODE_COMPOSER_BELOW = /Ask anything|ctrl\+p commands|shift\+tab agents|\besc\s+(?:again\s+to\s+)?interrupt/i;
const OPENCODE_PERM_HEADING_ANY = /△\s*Permission required/;
const OPENCODE_ALWAYS_HEADING_ANY = /△\s*Always allow/;
const OPENCODE_BODY_FORGED_OPTION = /\b(?:Allow once|Reject|Confirm|Cancel)\b.*⇆\s*select/;
const OPENCODE_2_ALWAYS_PREVIEW = "This will always allow the following patterns for this project.";
const OPENCODE_WRAPPED_HINT = /^  ┃  (?:ctrl\+f fullscreen {2,})?⇆ select {2,}enter confirm$/;
const OPENCODE_ANY_PERM_OPTIONS = /^  ┃   Allow once   (?:(?:Allow always|Always allow)   )?Reject(?: {2,}\S.*)?$/;

/**
 * M-5670 / M-5662 reusable detector: returns true when a live OpenCode / OpenCode 2 permission box has reached
 * OpenCode's maxHeight: 15 (8-row body) silent-clip ceiling or is in fullscreen-minimized mode, meaning additional
 * command lines may be hidden by the terminal itself. Accepts either plain or ANSI-styled pane captures.
 */
export function opencodePermissionBodyCapped(pane: string): boolean {
  const lines = pane.replace(/\x1b\[[0-9;]*m/g, "").replace(/\r/g, "").split("\n").map(l => l.trimEnd());
  let optionIdx = -1;
  for (let i = lines.length - 1; i >= 0; i--) {
    if (OPENCODE_ANY_PERM_OPTIONS.test(lines[i]!)) { optionIdx = i; break; }
  }
  if (optionIdx < 3) return false;
  let headingIdx = -1;
  for (let i = optionIdx - 1; i >= 0; i--) {
    if (lines[i]!.startsWith("  ┃  △ Permission required")) { headingIdx = i; break; }
  }
  if (headingIdx < 1 || !lines[headingIdx - 1]!.startsWith("  ┃")) return false;
  const topIdx = headingIdx - 1;
  let bottomIdx = optionIdx;
  while (bottomIdx + 1 < lines.length && lines[bottomIdx + 1]!.startsWith("  ┃")) bottomIdx++;
  if (bottomIdx - topIdx + 1 >= OPENCODE_DIALOG_MAX_UNCLIPPED_HEIGHT) return true;
  for (let i = optionIdx; i <= bottomIdx; i++) {
    if (/ctrl\+f\s+minimize\b/.test(lines[i]!)) return true;
  }
  return false;
}

interface StyledRow {
  text: string;
  fg: Array<string | null>;
  bg: Array<string | null>;
  rev: boolean[];
}

/**
 * Parse one line of `tmux capture-pane -p -e` into aligned visible characters and SGR `(fg, bg, rev)` attributes.
 * Fails closed (null) on any non-SGR escape sequence or raw control character.
 */
function parseStyledRow(raw: string): StyledRow | null {
  const textChars: string[] = [];
  const fgArr: Array<string | null> = [];
  const bgArr: Array<string | null> = [];
  const revArr: boolean[] = [];
  let fg: string | null = null;
  let bg: string | null = null;
  let rev = false;

  for (let i = 0; i < raw.length; ) {
    const ch = raw.charCodeAt(i);
    if (ch === 0x1b) {
      if (raw.charCodeAt(i + 1) !== 0x5b) return null; // Non-CSI escape: fail closed.
      let j = i + 2;
      while (j < raw.length) {
        const c = raw.charCodeAt(j);
        if ((c >= 0x30 && c <= 0x39) || c === 0x3b) { j++; continue; }
        break;
      }
      if (j >= raw.length || raw.charCodeAt(j) !== 0x6d) return null; // Non-SGR CSI: fail closed.
      const paramStr = raw.slice(i + 2, j);
      const params = paramStr === "" ? [0] : paramStr.split(";").map(s => (s === "" ? 0 : Number(s)));
      for (let k = 0; k < params.length; k++) {
        const p = params[k]!;
        if (!Number.isInteger(p) || p < 0) return null;
        if (p === 0) { fg = null; bg = null; rev = false; }
        else if (p === 7) rev = true;
        else if (p === 27) rev = false;
        else if ((p >= 30 && p <= 37) || (p >= 90 && p <= 97)) fg = String(p);
        else if (p === 39) fg = null;
        else if ((p >= 40 && p <= 47) || (p >= 100 && p <= 107)) bg = String(p);
        else if (p === 49) bg = null;
        else if (p === 38 || p === 48) {
          const mode = params[k + 1];
          if (mode === 5) {
            if (k + 2 >= params.length) return null;
            const val = `5:${params[k + 2]}`;
            if (p === 38) fg = val; else bg = val;
            k += 2;
          } else if (mode === 2) {
            if (k + 4 >= params.length) return null;
            const val = `2:${params[k + 2]},${params[k + 3]},${params[k + 4]}`;
            if (p === 38) fg = val; else bg = val;
            k += 4;
          } else {
            return null;
          }
        }
      }
      i = j + 1;
      continue;
    }
    if (ch < 0x20 || ch === 0x7f) return null; // Control char: fail closed.
    textChars.push(raw[i]!);
    fgArr.push(fg);
    bgArr.push(bg);
    revArr.push(rev);
    i++;
  }
  return { text: textChars.join(""), fg: fgArr, bg: bgArr, rev: revArr };
}

interface ParsedOptionSpan {
  label: string;
  start: number;
  end: number;
}

function matchOptionSpans(optLine: string, variant: "oc1-perm" | "oc1-always" | "oc2-perm"): ParsedOptionSpan[] | null {
  let labels: string[];
  if (variant === "oc1-perm") {
    const m = /^  ┃   (Allow once)   (Allow always)   (Reject)(?: {2,}\S.*)?$/.exec(optLine);
    if (!m) return null;
    labels = [m[1]!, m[2]!, m[3]!];
  } else if (variant === "oc1-always") {
    const m = /^  ┃   (Confirm)   (Cancel)(?: {2,}\S.*)?$/.exec(optLine);
    if (!m) return null;
    labels = [m[1]!, m[2]!];
  } else {
    const m = /^  ┃   (Allow once)   (?:(Always allow)   )?(Reject)(?: {2,}\S.*)?$/.exec(optLine);
    if (!m) return null;
    labels = m[2] ? [m[1]!, m[2], m[3]!] : [m[1]!, m[3]!];
  }
  const spans: ParsedOptionSpan[] = [];
  let pos = 6; // "  ┃   "
  for (const label of labels) {
    if (optLine.slice(pos, pos + label.length) !== label) return null;
    spans.push({ label, start: pos, end: pos + label.length });
    pos += label.length + 3; // "   " between choices
  }
  return spans;
}

interface OpenCodeStyledCardSpec {
  variant: "oc1-perm" | "oc1-always" | "oc2-perm";
  title: "OpenCode" | "OpenCode 2";
  idPrefix: string;
  headingText: "Permission required" | "Always allow";
  headingAny: RegExp;
  plainActive: (plainPane: string) => boolean;
}

export function parseOpenCodeStyledCard(styledPane: string, spec: OpenCodeStyledCardSpec): RemoteQuestionCard | null {
  if (styledPane.length > STYLED_PANE_MAX) return null;
  const rawLines = styledPane.replace(/\r/g, "").split("\n");
  const rows: StyledRow[] = [];
  for (const raw of rawLines) {
    const parsed = parseStyledRow(raw);
    if (!parsed) return null;
    rows.push(parsed);
  }
  const plainLines = rows.map(r => r.text.trimEnd());
  const plainPane = plainLines.join("\n");
  if (plainPane.length > PLAIN_PANE_MAX || !spec.plainActive(plainPane)) return null;

  // Locate the anchored option row from the bottom.
  let optionIdx = -1;
  for (let i = rows.length - 1; i >= 0; i--) {
    if (matchOptionSpans(plainLines[i]!, spec.variant)) { optionIdx = i; break; }
  }
  if (optionIdx < 3) return null;

  // Find the heading row above the option row.
  const expectedHeading = `  ┃  △ ${spec.headingText}`;
  let headingIdx = -1;
  for (let i = optionIdx - 1; i >= 0; i--) {
    if (rows[i]!.text.startsWith(expectedHeading)) { headingIdx = i; break; }
  }
  if (headingIdx < 2) return null;

  // Establish card border SGR style and interior card width from the heading row.
  const headingRow = rows[headingIdx]!;
  if (headingRow.text.slice(0, 3) !== "  ┃") return null;
  const borderFg = headingRow.fg[2] ?? null;
  const borderBg = headingRow.bg[2] ?? null;
  const cardBg = headingRow.bg[3] ?? null;
  if (borderFg === null || cardBg === null) return null;
  let cardWidth = 3;
  while (cardWidth < headingRow.text.length && headingRow.bg[cardWidth] === cardBg) cardWidth++;
  if (cardWidth < OPENCODE_MIN_CARD_WIDTH) return null;
  if (headingRow.text.slice(0, cardWidth).trimEnd() !== expectedHeading) return null;

  // Explicit top edge: row directly above heading is blank `  ┃` padding, and row above THAT is outside the `┃` box
  // (proves the top of the dialog did not scroll off the pane).
  const topIdx = headingIdx - 1;
  if (rows[topIdx]!.text.slice(0, cardWidth).trimEnd() !== "  ┃") return null;
  if (/^\s*[┃│|]/.test(plainLines[topIdx - 1]!)) return null;

  // Explicit bottom edge: walk downward while consecutive rows carry the same dialog left border `  ┃`.
  let bottomIdx = optionIdx;
  while (
    bottomIdx + 1 < rows.length
    && rows[bottomIdx + 1]!.text.slice(0, 3) === "  ┃"
    && rows[bottomIdx + 1]!.fg[2] === borderFg
    && rows[bottomIdx + 1]!.bg[2] === borderBg
  ) {
    bottomIdx++;
  }

  // Detect whether the box reached OpenCode's maxHeight: 15 (8-row body) silent-clip ceiling or fullscreen-minimized mode.
  // Per M-5670 ruling: when capped, build a refuse-only card (Reject via Escape, zero approving choices, plus a note).
  const boxHeight = bottomIdx - topIdx + 1;
  let fullscreenExpanded = false;

  // Nothing composer-like may appear below the dialog.
  for (let i = bottomIdx + 1; i < rows.length; i++) {
    if (OPENCODE_COMPOSER_BELOW.test(plainLines[i]!)) return null;
  }

  // Every row in the dialog box MUST start with `  ┃` (zero column-0 rows) and carry the identical border SGR style.
  for (let i = topIdx; i <= bottomIdx; i++) {
    const r = rows[i]!;
    if (r.text.slice(0, 3) !== "  ┃") return null;
    if (r.fg[2] !== borderFg || r.bg[2] !== borderBg) return null;
  }

  // Reject duplicate headings anywhere above the option row (forged heading inside command output).
  let headingCount = 0;
  for (let i = 0; i < optionIdx; i++) {
    if (spec.headingAny.test(plainLines[i]!)) headingCount++;
  }
  if (headingCount !== 1) return null;

  // Validate option bar row: full-card-width barBg fill, inline/wrapped hints, and unique SGR-highlighted option.
  const optRow = rows[optionIdx]!;
  const barBg = optRow.bg[3] ?? null;
  if (barBg === null || optRow.rev[3] === true || optRow.text.length < cardWidth) return null;
  const optLine = optRow.text.slice(0, cardWidth).trimEnd();
  if (/ctrl\+f\s+minimize\b/.test(optLine)) fullscreenExpanded = true;
  const spans = matchOptionSpans(optLine, spec.variant);
  if (!spans) return null;

  const hasInlineHints = HINT_INLINE.test(optLine);
  let hasWrappedHints = false;
  for (let i = optionIdx + 1; i <= bottomIdx; i++) {
    const belowInner = rows[i]!.text.slice(0, cardWidth).trimEnd();
    if (/ctrl\+f\s+minimize\b/.test(belowInner)) fullscreenExpanded = true;
    if (OPENCODE_WRAPPED_HINT.test(belowInner)) hasWrappedHints = true;
  }
  if (!hasInlineHints && !hasWrappedHints) return null;
  if (hasInlineHints && optLine.length < cardWidth - OPENCODE_FOOTER_RIGHT_PAD_MAX) return null;
  const capped = boxHeight >= OPENCODE_DIALOG_MAX_UNCLIPPED_HEIGHT || fullscreenExpanded;

  // Determine the single SGR-highlighted option on `optionIdx`.
  const barStyle = `${barBg}|0`;
  for (let k = 0; k < spans.length - 1; k++) {
    const mid = spans[k]!.end + 1; // Middle space of the 3-space gap between pills is always barBg.
    if (`${optRow.bg[mid] ?? ""}|${optRow.rev[mid] ? "1" : "0"}` !== barStyle) return null;
  }
  let selectedIndex = -1;
  for (let k = 0; k < spans.length; k++) {
    const { start, end } = spans[k]!;
    const firstStyle = `${optRow.bg[start] ?? ""}|${optRow.rev[start] ? "1" : "0"}`;
    for (let c = start + 1; c < end; c++) {
      if (`${optRow.bg[c] ?? ""}|${optRow.rev[c] ? "1" : "0"}` !== firstStyle) return null; // Mixed style inside label.
    }
    if (firstStyle !== barStyle) {
      if (selectedIndex >= 0) return null; // Multiple options highlighted: fail closed.
      selectedIndex = k;
    }
  }
  if (selectedIndex < 0) return null; // No option highlighted: fail closed.

  // Full card width check on the option bar: every cell in [3, cardWidth) is either barBg or inside the highlighted pill,
  // and the bar background must stop at the exact same right edge `cardWidth` as the heading's card background.
  if (cardWidth < optRow.text.length && optRow.bg[cardWidth] === barBg) return null;
  const sel = spans[selectedIndex]!;
  for (let c = 3; c < cardWidth; c++) {
    if (c >= sel.start - 1 && c <= sel.end) continue;
    if (optRow.bg[c] !== barBg || optRow.rev[c]) return null;
  }

  // Validate body rows strictly between heading and option row (sliced to cardWidth, excluding any right-hand sidebar).
  const rawBodyLines: string[] = [];
  const bodyTexts: string[] = [];
  for (let i = headingIdx + 1; i < optionIdx; i++) {
    if (rows[i]!.text.length < cardWidth) return null;
    const inner = rows[i]!.text.slice(0, cardWidth).trimEnd();
    if (inner === "  ┃") {
      rawBodyLines.push(inner);
      continue;
    }
    if (!/^  ┃  /.test(inner)) return null; // Unindented / column-0 forgery inside body.
    if (OPENCODE_BODY_FORGED_OPTION.test(inner)) return null;
    const bodyText = inner.slice(3).trim();
    if (spec.variant === "oc2-perm" && bodyText === OPENCODE_2_ALWAYS_PREVIEW) return null;
    rawBodyLines.push(inner);
    bodyTexts.push(bodyText);
  }
  if (bodyTexts.length === 0) return null;

  // Fail closed (no card -> text-only hold) when the box reaches OpenCode's maxHeight: 15 (8-row body) silent-clip
  // ceiling or fullscreen-minimized mode, per M-5670 ruling (M-5662 will later auto-refuse via opencodePermissionBodyCapped).
  if (capped) return null;

  // Build real options per backend semantics.
  // - Reject / Cancel always use submitKey: "Escape" (directly cancels/rejects without walking across Always allow).
  // - On OpenCode 2 with 3 options ("Allow once", "Always allow", "Reject"), moving onto "Always allow" replaces the
  //   command body with wildcard patterns; never blindly approve unseen patterns or walk across index 1. Require
  //   cursor === 0 ("Allow once", real command visible) and offer Allow once (row 0) + Reject (Escape).
  let options: RemoteCardOption[];
  let cursor: number;
  if (spec.variant === "oc2-perm") {
    if (spans.length === 3) {
      if (selectedIndex !== 0) return null;
      options = [
        { n: 1, title: "Allow once", recommended: false, description: null, row: 0 },
        { n: 2, title: "Reject", recommended: false, description: null, submitKey: "Escape" },
      ];
      cursor = 0;
    } else {
      options = [
        { n: 1, title: "Allow once", recommended: false, description: null, row: 0 },
        { n: 2, title: "Reject", recommended: false, description: null, submitKey: "Escape" },
      ];
      cursor = selectedIndex;
    }
  } else if (spec.variant === "oc1-perm") {
    options = [
      { n: 1, title: "Allow once", recommended: false, description: null, row: 0 },
      { n: 2, title: "Allow always", recommended: false, description: null, row: 1 },
      { n: 3, title: "Reject", recommended: false, description: null, submitKey: "Escape" },
    ];
    cursor = selectedIndex;
  } else {
    options = [
      { n: 1, title: "Confirm", recommended: false, description: null, row: 0 },
      { n: 2, title: "Cancel", recommended: false, description: null, submitKey: "Escape" },
    ];
    cursor = selectedIndex;
  }

  const question = [`△ ${spec.headingText}`, ...bodyTexts].join("\n");
  const identity = `${spec.idPrefix}:${createHash("sha256").update(
    JSON.stringify([spec.idPrefix, spec.headingText, ...rawBodyLines, ...options.map(o => o.title)]),
  ).digest("hex")}`;

  return {
    kind: "question",
    identity,
    title: spec.title,
    question,
    page: "options",
    options,
    freeText: false,
    cursor,
    typed: null,
    rowWidth: 0,
    horizontal: true,
    noSkip: true,
    webOnly: true,
    humanOnly: true,
  };
}

/** M-5670: remoteCardStyled reader for OpenCode 1 manual-mode `△ Permission required` prompt. */
export function opencodePermissionCard(styledPane: string): RemoteQuestionCard | null {
  return parseOpenCodeStyledCard(styledPane, {
    variant: "oc1-perm",
    title: "OpenCode",
    idPrefix: "opencode-permission",
    headingText: "Permission required",
    headingAny: OPENCODE_PERM_HEADING_ANY,
    plainActive: opencodePermissionPromptActive,
  });
}

/** M-5670: remoteCardStyled reader for OpenCode 1 manual-mode `△ Always allow` confirmation page. */
export function opencodeAlwaysCard(styledPane: string): RemoteQuestionCard | null {
  return parseOpenCodeStyledCard(styledPane, {
    variant: "oc1-always",
    title: "OpenCode",
    idPrefix: "opencode-always",
    headingText: "Always allow",
    headingAny: OPENCODE_ALWAYS_HEADING_ANY,
    plainActive: opencodeAlwaysConfirmActive,
  });
}
