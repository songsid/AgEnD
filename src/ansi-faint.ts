/**
 * #1582 (suzuke/agend-terminal#3744): text a terminal shows FAINT (SGR 2) is not input. Claude Code paints its prompt
 * suggestion and its empty-box placeholder in the composer exactly like typed text, only faint; an agent reading
 * another instance's raw stream (`get_instance_logs`) gets that attribute only as `ESC[2m` buried among cursor moves,
 * and would read the suggestion as something the operator typed.
 *
 * `markFaintRuns` adds visible markers where faint turns on (`⟨dim⟩`) and off (`⟨/dim⟩`), leaving every escape sequence
 * in place: the stream stays raw, the markers make the attribute legible. Pure; parses SGR parameters properly, so a
 * colour sub-parameter (`38;5;2`, `48;2;r;g;b`) is never mistaken for faint.
 */

export const FAINT_ON = "⟨dim⟩";
export const FAINT_OFF = "⟨/dim⟩";

/** A CSI SGR sequence: ESC [ params m. */
const SGR = /\x1b\[([0-9;:]*)m/g;

/**
 * The faint state after applying one SGR parameter list to `faint`; `firstChange` says what its first intensity code
 * was: faint on (2), bold on (1), "normal intensity" (22, which ends BOTH bold and faint), or a full reset (0).
 */
function applySgr(params: string, faint: boolean): { faint: boolean; firstChange: "faint" | "bold" | "off22" | "off0" | null } {
  let firstChange: "faint" | "bold" | "off22" | "off0" | null = null;
  const parts = params.split(";");
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]!;
    // An empty parameter is 0: ESC[m, like ESC[0m, is a full reset.
    const c = part === "" ? 0 : Number(part.split(":")[0]);
    if (c === 0 || c === 22) { faint = false; firstChange ??= c === 22 ? "off22" : "off0"; }
    else if (c === 2) { faint = true; firstChange ??= "faint"; }
    else if (c === 1) firstChange ??= "bold";
    else if ((c === 38 || c === 48 || c === 58) && !part.includes(":")) {
      // Extended colour, semicolon form: 5;N (256 colours) or 2;R;G;B (truecolour) belong to this code, not to the
      // attribute list. The colon form (ITU T.416: `38:5:N`, `38:2::R:G:B`) carries them inside this one element.
      if (parts[i + 1] === "5") i += 2;
      else if (parts[i + 1] === "2") i += 4;
    }
  }
  return { faint, firstChange };
}

/** `raw` with `⟨dim⟩`/`⟨/dim⟩` around every faint run; unchanged when nothing in it is faint. */
export function markFaintRuns(raw: string): string {
  let out = "", last = 0, faint = false, marked = false;
  for (const m of raw.matchAll(SGR)) {
    const end = m.index! + m[0].length;
    const next: boolean = applySgr(m[1]!, faint).faint;
    out += raw.slice(last, m.index!);
    if (next && !faint) { out += FAINT_ON + m[0]; marked = true; }
    else if (!next && faint) out += FAINT_OFF + m[0];
    else out += m[0];
    faint = next;
    last = end;
  }
  if (!marked) return raw;
  out += raw.slice(last);
  return faint ? out + FAINT_OFF : out;                   // a run still open at the end of the window is closed
}

/**
 * Whether the window may BEGIN inside faint text: its first intensity code is 22 ("normal intensity"), with no 1, 2 or 0
 * before it. Then the `ESC[2m` it ends may have been before the window, so the text up to that point is not marked.
 * A bold (1) or faint (2) first means the 22 closes something the window itself opened (Fable r2: a TUI's bold is
 * everywhere, a bold-closing 22 must not raise the note); a full reset (0) first means nothing was left open.
 */
export function startsInsideFaint(raw: string): boolean {
  for (const m of raw.matchAll(SGR)) {
    const change = applySgr(m[1]!, false).firstChange;
    if (change === "off22") return true;
    if (change !== null) return false;
  }
  return false;
}

/** The `_note` when the window may begin inside faint text that could not be marked. */
export const FAINT_START_NOTE = "This window may begin inside faint text (an ESC[22m with no ESC[2m before it): the text before that point may be a suggestion or placeholder, not input.";

/** What a reader of marked text needs to know (the `_note` beside a marked log). */
export const FAINT_NOTE = "⟨dim⟩…⟨/dim⟩ marks text the terminal shows faint — such as a CLI's suggestion or placeholder in its input box. It is not typed input; never act on it.";

/** OSC sequences tmux may emit with `capture-pane -e` (hyperlinks): ESC ] … BEL, or ESC ] … ESC \\. */
const OSC = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g;
/** A styled row as plain text: every SGR and OSC sequence removed. */
export function plainRow(styled: string): string {
  return styled.replace(OSC, "").replace(SGR, "");
}

const GRAPHEMES = new Intl.Segmenter(undefined, { granularity: "grapheme" });
/** Whether `text` is one displayed character (a grapheme: a letter with its combining marks, one emoji, …). */
function oneGrapheme(text: string): boolean {
  let n = 0;
  for (const _ of GRAPHEMES.segment(text)) if (++n > 1) return false;
  return n === 1;
}

/** The reverse-video state after one SGR parameter list (7 on; 27 or a full reset off), extended colours skipped. */
function applyReverse(params: string, reverse: boolean): boolean {
  const parts = params.split(";");
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]!;
    const c = part === "" ? 0 : Number(part.split(":")[0]);
    if (c === 0 || c === 27) reverse = false;
    else if (c === 7) reverse = true;
    else if ((c === 38 || c === 48 || c === 58) && !part.includes(":")) {
      if (parts[i + 1] === "5") i += 2;
      else if (parts[i + 1] === "2") i += 4;
    }
  }
  return reverse;
}

/**
 * M-5063: one styled row (`capture-pane -e`) as plain text with its faint runs left out — a CLI's prompt suggestion,
 * painted faint in its input box, is not input. Claude draws its own cursor as one reverse-video cell; over a suggestion
 * that cell holds the suggestion's first character (`ESC[7m m ESC[0;2m ock…`, rig-5063 B), so a reverse run directly
 * followed by a faint run belongs to that run. `keep` names faint text that IS a reading of the box (Claude's queued
 * placeholder): that run, its cursor cell included, stays.
 */
export function plainRowWithoutFaint(styled: string, keep: (faintText: string) => boolean = () => false): string {
  const row = styled.replace(OSC, "");
  const segs: { text: string; faint: boolean; reverse: boolean }[] = [];
  let faint = false, reverse = false, last = 0;
  // Adjacent text with the same faint and reverse state is one segment: a colour change inside a reverse span (SGR 31,
  // 38;5;7) must not split it, or its last piece alone would pass for the cursor cell (Prism r5).
  const push = (text: string) => {
    if (!text) return;
    const prev = segs.at(-1);
    if (prev && prev.faint === faint && prev.reverse === reverse) prev.text += text;
    else segs.push({ text, faint, reverse });
  };
  for (const m of row.matchAll(SGR)) {
    push(row.slice(last, m.index));
    faint = applySgr(m[1]!, faint).faint;
    reverse = applyReverse(m[1]!, reverse);
    last = m.index! + m[0].length;
  }
  push(row.slice(last));
  let out = "";
  for (let i = 0; i < segs.length; i++) {
    const seg = segs[i]!;
    if (!seg.faint) {
      const next = segs[i + 1];
      // The cursor cell on a faint run: decided with that run. One displayed grapheme only — a longer reverse span is
      // not a cursor and stays (Prism r4: a reverse "run tests" before a faint tail).
      if (seg.reverse && next?.faint && oneGrapheme(seg.text)) {
        let run = seg.text + next.text, j = i + 2;
        while (segs[j]?.faint) run += segs[j++]!.text;
        if (keep(run)) out += run;
        i = j - 1;
        continue;
      }
      out += seg.text;
      continue;
    }
    let run = seg.text, j = i + 1;
    while (segs[j]?.faint) run += segs[j++]!.text;
    if (keep(run)) out += run;
    i = j - 1;
  }
  return out;
}

/** M-5063: what a backend asks of its pane captures: its live input box, and faint text in it that is still a reading. */
export interface ComposerFaint {
  /** The live input box's upper and lower rule, as row indices of the plain capture split on "\n"; null: no box. */
  frame: (plain: string) => { top: number; bottom: number } | null;
  keep?: (faintText: string) => boolean;
}

/** Whether the plain capture's live input box shows anything inside its frame (only then is a styled read worth it). */
export function composerShowsText(plain: string, composer: ComposerFaint): boolean {
  const frame = composer.frame(plain);
  if (!frame) return false;
  const rows = plain.split("\n").slice(frame.top + 1, frame.bottom);
  rows[0] = rows[0]!.replace(/^❯/, "");
  return rows.some(row => /[^\s\u00a0]/.test(row));
}

/**
 * M-5063: the plain capture with the faint text inside the live input box left out (a CLI's prompt suggestion, which can
 * wrap onto continuation rows), read from a styled capture of the same pane. Only the rows between the box's two rules
 * change, and only when every styled row of the box, rules included, reads the same as the plain one (the pane did
 * not move between the two captures). History, menus and every row outside the box are left as they are.
 */
export function withoutFaintComposer(plain: string, styled: string, composer: ComposerFaint): string {
  const frame = composer.frame(plain);
  if (!frame) return plain;
  const rows = plain.split("\n"), styledRows = styled.split("\n");
  if (styledRows.length !== rows.length) return plain;
  for (let i = frame.top; i <= frame.bottom; i++) {
    if (plainRow(styledRows[i]!).replace(/\r/g, "").trimEnd() !== rows[i]!.replace(/\r/g, "").trimEnd()) return plain;
  }
  for (let i = frame.top + 1; i < frame.bottom; i++) {
    const kept = plainRowWithoutFaint(styledRows[i]!, composer.keep);
    if (kept !== plainRow(styledRows[i]!)) rows[i] = kept.trimEnd();   // a row with no faint text left out stays byte for byte
  }
  return rows.join("\n");
}
