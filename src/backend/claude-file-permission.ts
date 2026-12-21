import { createHash } from "node:crypto";
import { SELECTION_REQUEST_MAX } from "../selection-card.js";
import type { RemoteQuestionCard, RuntimeDialog } from "./types.js";

const TITLE = /^ (?:Read|Edit|Create|Overwrite) file\r?$/m;
const SESSION_ROW = /^ [❯› ] 2\. Yes, (?:allow reading from |and switch to accept edits )/m;
const MENU = /^ ([❯› ]) ([123])\. (.+)$/;
const FOOTER = "tab to amend · esc to cancel";
const EDIT_GRANT = "Yes, and switch to accept edits (auto-approve file edits and common file commands) for this session; Yes, and always allow access to ";

/** M-4882: the file menu is not a shell permission, even when both ask "Do you want to proceed?".
 * Recognize the hold more broadly than the buttons. A clipped or changed request stays in the terminal. */
function fileMenu(pane: string): string[] | null {
  if (!TITLE.test(pane) && !SESSION_ROW.test(pane)) return null;
  const rows = pane.replace(/\r/g, "").trimEnd().split("\n");
  const last = rows.at(-1)?.trim() ?? "";
  if (!/esc to cancel$/i.test(last) && !/^(?:[❯›] )?\d+\. /.test(last)) return null;
  let top = rows.length - 1;
  while (top >= 0 && !/^─{10,}$/.test(rows[top]!)) top--;
  const body = rows.slice(top + 1);
  // A large diff may push the title off screen. Hold its grant row, but never offer a partial diff.
  if (!TITLE.test(body[0] ?? "") && !body.some(row => SESSION_ROW.test(row))) return null;
  if (!body.some(row => /^ [❯› ] \d+\. /.test(row))) return null;
  return body;
}

function fileCard(pane: string): RemoteQuestionCard | null {
  if (pane.length > SELECTION_REQUEST_MAX || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(pane)) return null;
  const rows = fileMenu(pane);
  if (!rows || !TITLE.test(rows[0]!) || rows.at(-1)?.trim() !== FOOTER || !/^─{10,}\r?$/m.test(pane)) return null;
  const read = rows[0] === " Read file";
  const start = read ? 2 : 3;
  let end = rows.length - 1;
  while (end > start && !/^╌{10,}$/.test(rows[end]!)) end--;
  if (rows[start - 1] !== "" || !/^╌{10,}$/.test(rows[start]!) || end <= start + 1 || rows[end + 1] !== "") return null;
  const preview = rows.slice(start + 1, end);
  const question = rows[end + 2];
  if (read) {
    if (preview.length !== 1 || !/^ Read\([^…]+\)$/.test(preview[0]!) || question !== " Do you want to proceed?") return null;
  } else {
    const path = rows[1]?.trim();
    const name = path?.split(/[\\/]/).at(-1);
    const verb = rows[0] === " Edit file" ? "make this edit to" : rows[0] === " Create file" ? "create" : "overwrite";
    const line = verb === "create" ? /^ +\d+ / : /^ +\d+ [ +-]/;
    if (!name || path?.includes("…") || question !== ` Do you want to ${verb} ${name}?` || preview.some(row => !line.test(row))) return null;
  }

  const choices = rows.slice(end + 3, -2);
  if (rows.at(-2) !== "") return null;
  const labels: string[] = [];
  let cursor: number | null = null;
  for (const row of choices) {
    const option = MENU.exec(row);
    if (!option) {
      if (labels.length !== 2 || !/^ {6}\S/.test(row)) return null;
      labels[1] += " " + row.trim();
      continue;
    }
    if (Number(option[2]) !== labels.length + 1) return null;
    if (option[1] !== " ") {
      if (cursor !== null) return null;
      cursor = labels.length;
    }
    labels.push(option[3]!);
  }
  if (cursor === null || labels[0] !== "Yes" || labels[2] !== "No") return null;
  const grant = labels[1]!;
  if (grant.includes("…")) return null;
  if (read ? !/^Yes, allow reading from .+ during this session$/.test(grant)
    : !grant.startsWith(EDIT_GRANT) || !/^.+ for this session \(shift\+tab\)$/.test(grant.slice(EDIT_GRANT.length))) return null;

  // Bind every displayed row, including the diff and folder grant. Only the active option can move.
  const request = [...rows.slice(0, end + 3), ...choices.map(row => row.replace(/^ [❯›] /, "   "))];
  return {
    kind: "question", title: "Claude Code", page: "options",
    identity: "claude-file:" + createHash("sha256").update(request.join("\n")).digest("hex"),
    question: [rows[0]!.trim(), ...(read ? [] : [rows[1]!.trim()]), ...preview, question!.trim()].join("\n"),
    options: labels.map((title, i) => ({ n: i + 1, title, recommended: false, description: null })),
    cursor, freeText: false, typed: null, rowWidth: 0, noSkip: true, webOnly: true, humanOnly: true,
  };
}

export const claudeFilePermission: RuntimeDialog = {
  pattern: TITLE,
  isActive: pane => fileMenu(pane) !== null,
  requestIdentity: pane => fileCard(pane)?.identity ?? fileMenu(pane)?.join("\n") ?? null,
  remoteCard: fileCard,
  interactionKind: "permission", humanOnly: true, keys: [], holdOnly: true, blocksDelivery: true, inputBlocked: true,
  description: "Claude file permission — waiting for a person",
};
