/**
 * M-4467: Claude Code's `/effort <level>` always saves the level as the credential profile's default
 * (`modelSettings.<model>.effortLevel` in its settings.json, "saved as your default for new sessions"), which every agent on
 * that profile with no effort of its own then starts at. Its picker — `/effort` alone — can apply a level to this session
 * only. AgEnD changes one agent's effort through the picker: it opens it, moves the slider from the level it marks to the
 * one asked, and presses `s`. Verified on claude 2.1.346 (scripts/manual/claude-version-audit/m4467-*.sh):
 *
 *   Effort
 *
 *                                                    Faster                             Smarter
 *                                                    ──────────▲───────────────────────────────      Ultracode  off
 *                                                    low     medium     high     xhigh      max      tab to toggle
 *
 *     ←/→ to adjust · s to use this session only · enter to save · esc to cancel
 *
 * The footer is drawn from key hints (a key, then what it does), so the binary holds "use this session only" as one string
 * and the slider's hint only as its parts ("←/→", "to", "adjust"). The session-only words are in the CLI audit's precheck
 * manifest (sources.json): a release that changes them shows in the daily audit instead of every switch quietly falling
 * back to a restart.
 */

/** The picker's footer: what its `s` does. Without it on the pane, AgEnD presses nothing. */
export const CLAUDE_EFFORT_PICKER_SESSION_ONLY = "use this session only";
/** The picker's footer: the slider keys' hint (screen text, too short for the manifest's rule). */
export const CLAUDE_EFFORT_PICKER_ADJUST = "to adjust";
/** The slider's marker. */
const MARKER = "▲";
/** The levels a row of the slider may name, in the slider's order (the CLI's own words). */
const LEVEL_WORDS = ["low", "medium", "high", "xhigh", "max"] as const;

export interface ClaudeEffortPicker {
  /** The levels the slider offers, left to right. */
  levels: string[];
  /** The level the marker stands over (the nearest by column), or null when no marker row is read. */
  at: string | null;
}

/**
 * The open effort picker on a pane, or null when there is none: its footer names the session-only key and the slider keys,
 * and above the footer a row lists two or more of the CLI's levels. The marker row is the nearest one above the levels row
 * holding ▲; the level under it is the one whose word's middle column is nearest the marker's column.
 */
export function readClaudeEffortPicker(pane: string): ClaudeEffortPicker | null {
  const lines = String(pane ?? "").split("\n");
  let footer = -1;
  for (let i = lines.length - 1; i >= 0; i--) {
    if (lines[i]!.includes(CLAUDE_EFFORT_PICKER_SESSION_ONLY) && lines[i]!.includes(CLAUDE_EFFORT_PICKER_ADJUST)) { footer = i; break; }
  }
  if (footer < 0) return null;
  for (let i = footer - 1; i >= Math.max(0, footer - 8); i--) {
    const words = levelWords(lines[i]!);
    if (words.length < 2) continue;
    let at: string | null = null;
    for (let j = i - 1; j >= Math.max(0, i - 3); j--) {
      const col = columnOf(lines[j]!, MARKER);
      if (col < 0) continue;
      let best = Infinity;
      for (const w of words) {
        const d = Math.abs(w.middle - col);
        if (d < best) { best = d; at = w.word; }
      }
      break;
    }
    return { levels: words.map(w => w.word), at };
  }
  return null;
}

/**
 * The arrow keys that move the slider from `from` to `to` (tmux key names), or null when either is not on the slider.
 * An empty list: already there.
 */
export function claudeEffortPickerKeys(picker: ClaudeEffortPicker, to: string): string[] | null {
  if (!picker.at) return null;
  const a = picker.levels.indexOf(picker.at), b = picker.levels.indexOf(to);
  if (a < 0 || b < 0) return null;
  return Array.from({ length: Math.abs(b - a) }, () => (b > a ? "Right" : "Left"));
}

/** The CLI's level words on one row, each with its middle column (in characters, as the terminal draws them). */
function levelWords(line: string): Array<{ word: string; middle: number }> {
  const out: Array<{ word: string; middle: number }> = [];
  const chars = [...line];
  const re = /[a-z]+/g;
  const text = chars.join("");
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    if (!(LEVEL_WORDS as readonly string[]).includes(m[0])) continue;
    const start = [...text.slice(0, m.index)].length;
    out.push({ word: m[0], middle: start + (m[0].length - 1) / 2 });
  }
  // A levels row names only levels (and the picker's own words beside them, such as "tab to toggle").
  return out.length >= 2 && new Set(out.map(w => w.word)).size === out.length ? out : [];
}

/** The column (in characters) of `mark` on a row, or -1. */
function columnOf(line: string, mark: string): number {
  const i = line.indexOf(mark);
  return i < 0 ? -1 : [...line.slice(0, i)].length;
}
