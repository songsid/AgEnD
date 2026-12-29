/**
 * M-5231: Grok's tool-approval card, read from the pane (real frames: 1.0.46 to 1.0.89, tests/fixtures/grok-*).
 *
 *     ┃  ›  Remove a scratch directory
 *     ┃  │ mkdir -p … && rm -rf …
 *     ┃  1 (○) Yes, and don't ask again for anything (always-approve mode)
 *     ┃  2 (●) Yes, proceed
 *     ┃  3 (○) No, reject (type to add feedback)
 *     ┃  4 (○) Never allow: mkdir -p
 *
 *     1/4:select  │  Tab:next option  │  …          ← the card has the keyboard
 *     Tab/Space:permission  │  …                     ← it does not (after Esc): arrows and Enter go to the scrollback
 *
 * The preselected row, the numbers and the order differ by version (1.0.46 preselects "don't ask again", 1.0.89 starts at
 * 2 and lists that row last, unnumbered), so rows are found by their words and the cursor by its ●, never by a number.
 * With the keyboard, Up/Down move one row without wrapping and Enter chooses (measured on 1.0.70).
 */
import { createHash } from "node:crypto";
import type { RemoteCardOption, RemoteQuestionCard } from "./types.js";

const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g;
const BAR = /^[ \t]*┃(.*)$/;
const OPTION = /^[ \t]*(?:\d{1,2}[ \t]+)?\((●|○)\)[ \t]+(\S.*)$/;
const START_SUBAGENT = "Yes, start this subagent";
const SUBAGENT_FOOTER = /^\s*2\/3:select\s*│\s*Tab:next option\s*│\s*Ctrl\+f:show prompt\s*│\s*Ctrl\+c:cancel\s*│\s*Esc:scrollback\s*$/;
const isOnce = (label: string) => label === "Yes, proceed" || label === START_SUBAGENT;
const REJECT = /^No, reject\b/;
const FOCUSED = /(?:^|│)[ \t]*(?:\d\/)?\d:select[ \t]*│/;
const UNFOCUSED = /(?:^|│)[ \t]*Tab(?:\/Space)?:permission[ \t]*(?:│|$)/;
/** The words of an approval's own choices: Grok's quota menu and its "Stop running" card use the same radio rows. */
const CHOICE = /^(?:Yes, (?:proceed|start this subagent|allow once|send once|run this subagent|save draft)|No, reject|Never allow\b|Yes, and don't ask again)/;
/** Rows of a card at most: a longer capture is not one we can vouch for. */
const MAX_ROWS = 200;

export interface GrokPermission {
  /** The card has the keyboard: Up, Down and Enter act on its rows. */
  focused: boolean;
  /** The ● row, as an index into `options`. */
  cursor: number;
  options: string[];
  /** The "Yes, proceed" row: this one request, nothing remembered. */
  once: number;
  /** What Grok asks: the rows above the options, with the command's own spacing. */
  request: string[];
}

/** The live approval card at the bottom of `pane`, or null. A card quoted in the transcript has the composer below it. */
export function grokPermission(pane: string): GrokPermission | null {
  const rows = pane.replace(ANSI, "").replace(/\r/g, "").split("\n").map(row => row.trimEnd());
  let at = rows.length - 1;
  while (at >= 0 && !rows[at]!.trim()) at--;
  if (at < 0) return null;
  const footer = rows[at]!;
  const focused = FOCUSED.test(footer);
  if (!focused && !UNFOCUSED.test(footer)) return null;
  at--;
  while (at >= 0 && !rows[at]!.trim()) at--;
  const block: string[] = [];
  for (; at >= 0 && block.length <= MAX_ROWS; at--) {
    const bar = BAR.exec(rows[at]!);
    if (!bar) break;
    block.unshift(bar[1]!);
  }
  if (!block.length || block.length > MAX_ROWS) return null;
  while (block.length && !block.at(-1)!.trim()) block.pop();
  // The options are the block's last run of rows. A label wrapped by a narrow pane ends the run: held without buttons.
  const options: string[] = [];
  const marks: number[] = [];
  while (block.length) {
    const option = OPTION.exec(block.at(-1)!);
    if (!option) break;
    block.pop();
    options.unshift(option[2]!.trimEnd());
    marks.unshift(option[1] === "●" ? 1 : 0);
  }
  const once = options.findIndex(isOnce);
  if (once < 0 || !options.some(label => REJECT.test(label)) || marks.filter(Boolean).length !== 1) return null;
  if (options.filter(isOnce).length !== 1) return null;
  const request = block.map(row => row.replace(/^ {1,2}/, ""));
  while (request.length && !request[0]!.trim()) request.shift();
  while (request.length && !request.at(-1)!.trim()) request.pop();
  if (!request.length) return null;
  // Only the observed Ask card has this meaning. Other one-shot labels in the binary are not evidence.
  if (options[once] === START_SUBAGENT || request.some(row => row.includes("Start subagent"))) {
    if (!SUBAGENT_FOOTER.test(footer) || request.length !== 2 || !/^› +Start subagent ".+"\?$/.test(request[0]!) || request[1] !== "Permission mode: Ask"
      || options.length !== 3 || options[0] !== START_SUBAGENT || options[1] !== "No, reject (type to add feedback)"
      || options[2] !== "Yes, and don't ask again for anything (always-approve mode)") return null;
  }
  return { focused, cursor: marks.indexOf(1), options, once, request };
}

/**
 * Something that is Grok's approval card but that `grokPermission` cannot read whole (a wrapped label, a new row): the
 * barred block at the bottom with one of an approval's choices, and no composer below it. Held for a person, never answered.
 */
export function grokPermissionActive(pane: string): boolean {
  if (grokPermission(pane)) return true;
  const rows = pane.replace(ANSI, "").replace(/\r/g, "").split("\n").filter(row => row.trim());
  let end = rows.length - 1;
  while (end >= 0 && rows.length - 1 - end < 3 && !BAR.test(rows[end]!)) {
    if (/❯|[╭╰]/.test(rows[end]!)) return false;
    end--;
  }
  if (end < 0 || !BAR.test(rows[end]!)) return false;
  for (let i = end; i >= 0 && BAR.test(rows[i]!); i--) {
    const option = OPTION.exec(BAR.exec(rows[i]!)![1]!);
    if (option && CHOICE.test(option[2]!)) return true;
  }
  return false;
}

/** Which request is on screen: its words and choices, never the ●, the focus or the status rows. */
export function grokPermissionIdentity(pane: string): string | null {
  const card = grokPermission(pane);
  return card ? `grok-permission:${createHash("sha256").update(JSON.stringify([card.request, card.options])).digest("hex")}` : null;
}

/**
 * The card as a fleet admin answers it from the chat, with Grok's own choices. Null without the keyboard: an arrow would
 * move the scrollback, not the ●, so the person answers in the agent's View. Esc only leaves the card, so it is not offered.
 */
export function grokPermissionCard(pane: string): RemoteQuestionCard | null {
  const card = grokPermission(pane);
  if (!card?.focused) return null;
  const options: RemoteCardOption[] = card.options.map((title, index) => ({ n: index + 1, title, recommended: false, description: null }));
  return { kind: "question", identity: grokPermissionIdentity(pane)!, title: "Grok", question: card.request.join("\n"), page: "options",
    options, freeText: false, cursor: card.cursor, typed: null, rowWidth: 0, noSkip: true, webOnly: true, humanOnly: true };
}

export type GrokTrust = { directory: string };
/** Grok's startup folder trust, whole: the question, one directory, and its two choices with their keys. */
export function grokTrust(pane: string): GrokTrust | null {
  const rows = pane.replace(ANSI, "").replace(/\r/g, "").split("\n").map(row => row.trim()).filter(Boolean);
  const question = rows.findIndex(row => row === "Do you trust the contents of this directory?");
  if (question < 0) return null;
  // Any folder, however it is written (M-5362): trust does not depend on it, but the row has to be there.
  const directory = rows[question + 1] ?? "";
  const yes = rows.findIndex((row, index) => index > question + 1 && /^Yes, proceed\s+y$/.test(row));
  if (yes < 0 || !/^No, quit\s+n$/.test(rows[yes + 1] ?? "")) return null;
  return { directory };
}
