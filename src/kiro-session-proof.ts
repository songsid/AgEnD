/**
 * M-2025 / survey #2681 candidates 5 and 10: after a tui or V3 launch, AgEnD types
 * `/session-id` and `/title` into an idle composer. The session id is kiro's own
 * announcement (tui.js `showSessionId`), compared with the pin from #2617. A
 * mismatch is logged and surfaced; the pin is never replaced by a file-store guess.
 * A match (or a fresh launch that named an id) is logged; nothing is written (S-350: no reader ever used a file).
 * Legacy has no these commands: it keeps the tmux window name.
 *
 * Live 2.34.0 tui.js:
 *   showSessionId → announceSystem(`Session ID: ${id}\nResume with: kiro-cli --resume-id ${id}`)
 *                   or `Session ID: none`
 *   updateTitle   → showAlert(`Title set: ${title}`), or `Terminal title is disabled …` (the default)
 * The pane readers live with kiro's other layout readers (backend/kiro.ts: readKiroCommandComposer,
 * readKiroSessionIdAlert); the daemon types each command only into a positively empty composer and
 * takes the id only from an alert that was not on the pane before it typed (#2683).
 */
export const KIRO_SESSION_ID_COMMAND = "/session-id";

export type KiroObservedSessionId = string | "none";

export type KiroSessionIdProof =
  | { kind: "match"; id: string }
  | { kind: "fresh"; id: string }
  | { kind: "none" }
  | { kind: "mismatch"; pinned: string; observed: KiroObservedSessionId }
  | { kind: "unread" };

/**
 * Compare the pane's `/session-id` with the launch pin. `unread` and `mismatch`
 * must not be repaired by listing session files.
 */
export function proveKiroSessionId(pinned: string | null, observed: KiroObservedSessionId | null): KiroSessionIdProof {
  if (observed === null) return { kind: "unread" };
  if (pinned && observed !== pinned) return { kind: "mismatch", pinned, observed };
  if (observed === "none") return { kind: "none" };
  if (!pinned) return { kind: "fresh", id: observed };
  return { kind: "match", id: observed };
}

/** `/title <name>` for tui/V3. Empty or newline-bearing names are refused. */
export function kiroTitleCommand(instanceName: string): string | null {
  const name = instanceName.trim();
  if (!name || /[\n\r]/.test(name)) return null;
  return `/title ${name}`;
}
