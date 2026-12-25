/** Both TUIs keep the commands footer even with a draft. Require the whole
 * empty three-row box, including its top boundary, at the foot of the pane. */
export function emptyOpenCodeComposer(pane: string): boolean {
  const rows = pane.trimEnd().split(/\r?\n/);
  return /\bctrl\+p commands(?: +(?:• OpenCode )?[12]\.\d+\.\d+)?$/.test(rows.pop() ?? "")
    && /^  ╹▀+$/.test(rows.pop() ?? "")
    && /^  ┃  \S.* · \S/.test(rows.pop() ?? "")
    && rows.pop() === "  ┃" && rows.pop() === "  ┃" && rows.pop() === "  ┃"
    && rows.pop()?.trim() === "";
}

/**
 * M-5449: a sent message opens with `marker`: its first text row, right under its empty top row (or at the top of the screen),
 * with the rows after it when a narrow pane wraps it. The same text anywhere else, as in the command palette's filter, is
 * not a message.
 */
export function openCodeMessageOpensWith(pane: string, marker: string): boolean {
  const rows = pane.split(/\r?\n/), text = (row: string | undefined) => /^  ┃  (\S.*)$/.exec(row ?? "")?.[1]?.trimEnd() ?? null;
  return marker !== "" && rows.some((_, i) => {
    if (i > 0 && !/^  ┃ *$/.test(rows[i - 1]!)) return false;
    let seen = "";
    for (let n = i; ; n++) {
      const part = text(rows[n]);
      if (part === null) return false;
      seen += part;
      if (seen.startsWith(marker)) return true;
      if (!marker.startsWith(seen)) return false;
    }
  });
}
