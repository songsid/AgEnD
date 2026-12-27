/**
 * M-5706: whether AgEnD may type a quit command into a pane. Stop and pause type one so the CLI can leave by itself. A
 * prompt takes the same keys as its answer, so the command is typed only at the CLI's own idle input box, and its Enter
 * only once the box shows the command. Anything else (a prompt, a running turn, a screen no reader knows, a capture
 * that failed) is left untouched, and the caller stops the process itself.
 *
 * Pure: the daemon captures the pane and sends the keys.
 */
import type { CliBackend, RuntimeDialog } from "./backend/types.js";
import { inputAreaText } from "./pane-input-residue.js";
import { unrecognisedPromptShape } from "./unrecognised-prompt.js";

type QuitScreenBackend = Pick<CliBackend, "getReadyPattern"> & Partial<Pick<CliBackend,
  "getBusyPattern" | "signInScreenActive" | "readInputRow" | "inputDraft" | "idleComposerReady"
  | "isDeliveryInputReadyPane" | "isStableUnknownLayoutIdlePane" | "getBottomReadyPattern" | "readSteerComposer">>;

/** idle: the CLI's own input box with nothing over it. The others say why nothing may be typed. */
export type QuitScreen = "idle" | "prompt" | "busy" | "unknown";

/** Rows at the bottom of the pane read for a CLI that has no reader of its own input box (OpenCode). */
const TAIL_ROWS = 3;
/** A turn that can be interrupted, for a CLI without a busy pattern: OpenCode keeps its ready footer beside it. */
const INTERRUPTIBLE = /\besc\b[^\n]{0,16}\binterrupt\b/i;

const filledRows = (pane: string): string[] => pane.replace(/\r/g, "").split("\n").filter((row) => row.trim() !== "");
const matches = (pattern: RegExp | null | undefined, text: string): boolean => {
  if (!pattern) return false;
  pattern.lastIndex = 0;
  return pattern.test(text);
};
const dialogShows = (dialog: RuntimeDialog, pane: string): boolean =>
  dialog.isActive ? dialog.isActive(pane) : matches(dialog.pattern, pane);

/** Rows at the bottom of the pane in which a list of answers counts, however much of its own the CLI draws below it. */
const ANSWER_ROWS = 24;
const ANSWER = /^[ \t│┃|]*(?:([❯›⟩>])[ \t]*)?(\d{1,2})[.)][ \t]+\S/;
/**
 * A cursor on one of several numbered answers: a prompt, also one of a later version that no reader knows. Wider than
 * unrecognisedPromptShape on purpose (Muse draws four rows of input box below a question): a quoted list read as a
 * prompt only costs the quit command.
 */
function answerList(pane: string): boolean {
  const answers = filledRows(pane).slice(-ANSWER_ROWS).flatMap((row) => { const m = ANSWER.exec(row); return m ? [{ cursor: !!m[1], n: Number(m[2]) }] : []; });
  return answers.some((a) => a.cursor && answers.some((b) => !b.cursor && Math.abs(b.n - a.n) === 1));
}

/** The CLI's own input box, by its most specific reader; without one, its ready marker at the bottom of the pane. */
function composerShows(backend: QuitScreenBackend, pane: string): boolean {
  if (backend.idleComposerReady && !backend.idleComposerReady(pane)) return false;
  if (backend.readSteerComposer?.(pane) === "text") return false;   // Kiro's box with typed text in it is not empty
  // Empty, where it can be read: the command would join a draft, and Claude Code (2.1.346) keeps an approval open above one.
  if (backend.readInputRow) {
    const box = backend.readInputRow(pane);
    return box !== null && box.text.trim() === "" && !box.collapsedPastes && !box.queued;
  }
  if (backend.inputDraft) return backend.inputDraft(pane)?.rows.length === 0;
  if (backend.isDeliveryInputReadyPane) return backend.isDeliveryInputReadyPane(pane) || backend.isStableUnknownLayoutIdlePane?.(pane) === true;
  if (backend.idleComposerReady) return true;
  return matches(backend.getReadyPattern(), filledRows(pane).slice(-TAIL_ROWS).join("\n"));
}

/** What one fresh capture shows. `dialogs`: every dialog this backend knows, the ones AgEnD answers itself included. */
export function quitScreen(backend: QuitScreenBackend, dialogs: readonly RuntimeDialog[], pane: string): QuitScreen {
  if (pane.trim() === "") return "unknown";
  // A prompt first, whatever else is on screen: some CLIs keep their empty input box drawn below a question.
  if (dialogs.some((dialog) => dialogShows(dialog, pane)) || backend.signInScreenActive?.(pane) || unrecognisedPromptShape(pane) || answerList(pane)) return "prompt";
  if (matches(backend.getBusyPattern?.(), pane) || (!backend.getBusyPattern && INTERRUPTIBLE.test(filledRows(pane).slice(-TAIL_ROWS).join("\n")))) return "busy";
  return composerShows(backend, pane) ? "idle" : "unknown";
}

/** Rows that are the command itself: what is before it is drawn (a box edge, a prompt sign), never text. */
function commandRows(pane: string, command: string): number {
  const literal = command.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const row = new RegExp(`^[^\\p{L}\\p{N}/]*${literal}(?:\\s{2,}.*|[^\\p{L}\\p{N}]*)$`, "u");
  return filledRows(pane).filter((line) => row.test(line)).length;
}

/** The text in the CLI's input box, by a reader of its own; null without one, or on a screen it can't read. */
function composerText(backend: QuitScreenBackend, pane: string): string | null {
  const box = backend.readInputRow?.(pane)?.text ?? backend.inputDraft?.(pane)?.rows.join("\n");
  if (box !== undefined) return box.trim();
  const prompt = backend.getBottomReadyPattern?.();
  return prompt ? inputAreaText(pane, prompt)?.trim() ?? null : null;
}

/**
 * Whether Enter may follow the typed command: the command is all the input box holds, and no prompt came up since. Read
 * by the CLI's own reader, or as a row that is exactly the command and was not there before: a prompt swallows the
 * letters, and after a draft they are no row of their own. The command's own suggestion list is not a prompt, so of the
 * unknown shapes only a list of answers or a [y/n] counts.
 */
export function quitCommandTyped(backend: QuitScreenBackend, dialogs: readonly RuntimeDialog[], before: string, after: string, command: string): "typed" | "prompt" | "absent" {
  const shape = unrecognisedPromptShape(after);
  if (dialogs.some((dialog) => dialogShows(dialog, after)) || (shape && shape.kind !== "hints") || answerList(after)) return "prompt";
  return composerText(backend, after) === command || commandRows(after, command) > commandRows(before, command) ? "typed" : "absent";
}
