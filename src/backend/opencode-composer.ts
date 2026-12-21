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
