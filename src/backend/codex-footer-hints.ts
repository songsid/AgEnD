/** Codex 0.165's passive final hint row, separate from its authoritative status row.
 * Audited: bottom_pane/{footer.rs,chat_composer/warning_notice.rs}, key_hint.rs at rust-v0.165.0.
 * Recognising this row never proves readiness: callers still require the original status/composer proof.
 * Queue/quit/search/overlay hints and arbitrary status labels are deliberately not this grammar.
 */
const base = String.raw`(?:f(?:2[0-4]|1[0-9]|[1-9])|enter|tab|backspace|esc|del|delete|fwd del|home|end|pgup|pgdn|space|[↑↓←→]|[!-~])`;
const binding = String.raw`(?:ctrl\+|\^|⌃)?(?:shift\+|⇧)?(?:alt\+|⌥)?(?:super\+|⌘)?${base}`;
// ShortcutHint is one binding or a two-binding chord, not arbitrary text.
const shortcut = String.raw`${binding}(?: ${binding})?`;
const warningKey = String.raw`(?:${shortcut}|/warnings)`;
const count = String.raw`[1-9][0-9]*`;
const warning = String.raw`⚠[ \t]+(?:1[ \t]+warning[ \t]+·[ \t]+${warningKey}[ \t]+to view|(?:[2-9]|[1-9][0-9]+)[ \t]+warnings[ \t]+·[ \t]+${warningKey}[ \t]+to view|${count}(?:[ \t]+·[ \t]+${warningKey})?)`;
const hint = String.raw`(?:← for agents(?: · ${shortcut} for shortcuts)?|${shortcut} for shortcuts)`;
export const CODEX_PASSIVE_HINT_ROW = String.raw`[ \t]*(?:${hint}(?:[ \t]{2,}${warning})?|${warning})[ \t]*`;
const row = new RegExp(`^${CODEX_PASSIVE_HINT_ROW}$`, "iu");
/** At most one final row; a second footer or anything after it remains unrecognised. */
export function stripCodexPassiveHintRow(rows: string[]): void {
  if (!row.test(rows.at(-1) ?? "")) return;
  rows.pop();
  while (rows.length && !rows.at(-1)!.trim()) rows.pop();
}
export function withCodexPassiveHintTail(pattern: RegExp): RegExp {
  return new RegExp(pattern.source.slice(0, -1) + String.raw`(?:\r?\n${CODEX_PASSIVE_HINT_ROW})?(?:\r?\n[ \t⋆]*)*$`, pattern.flags);
}

// Positive tail shape for the known native contextless layout. Neither pattern authorizes input by itself:
// callers still bind the native launch and check dialogs, work, liveness and the exact operation.
const passiveComposer = (text: "Ask Codex to do anything" | "/status") => new RegExp(
  String.raw`(?:^|\n)[>›][ \t⋆]+${text}[ \t⋆]*\r?\n(?:(?:[ \t⋆]*|─{4,}[ \t]*)\r?\n){0,3}${CODEX_PASSIVE_HINT_ROW}(?:\r?\n[ \t⋆]*)*$`, "iu");
export const CODEX_EMPTY_PASSIVE_COMPOSER = passiveComposer("Ask Codex to do anything");
export const CODEX_STATUS_PASSIVE_COMPOSER = passiveComposer("/status");

// #4019: an interrupted native resume can have no footer at all. These exact tails are separate from the general
// passive-footer grammar. Callers must also prove an owned native resume with the context-only status configuration.
export function codexFooterlessResumeComposer(text: "Ask Codex to do anything" | "/status", sessionId?: string | null): RegExp {
  const blank = String.raw`[ \t]*\r?\n`;
  const interrupted = String.raw`(?:^|\n)■ Conversation interrupted - use /feedback if something went wrong[ \t]*\r?\n(?:${blank})*`;
  const prefixes = [interrupted];
  if (sessionId && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(sessionId)) {
    // The real once-typed /status replaces the interrupted tail with this metadata report. Unknown menus,
    // extra Session rows and arbitrary footer text cannot borrow it; the expected UUID comes from this owned launch.
    const field = String.raw`[ \t]+(?:Visit https://chatgpt\.com/settings/usage for up-to-date|information on rate limits and credits|(?:Model|Model provider|Directory|Permissions|Agents\.md|Account|Collaboration mode):[ \t]+[^\r\n]+)[ \t]*\r?\n`;
    const usage = String.raw`[ \t]+(?:Monthly limit|Weekly limit|5h limit):[ \t]+[^\r\n]+\r?\n`;
    prefixes.push(String.raw`(?:^|\n)/status[ \t]*\r?\n(?:${blank})*[ \t]+>_ OpenAI Codex \(v[0-9]+\.[0-9]+\.[0-9]+\)[ \t]*\r?\n(?:${blank}|${field})*[ \t]+Session:[ \t]+${sessionId}[ \t]*\r?\n(?:${blank}|${usage})*`);
  }
  return new RegExp(String.raw`(?:${prefixes.join("|")})(?:─{4,}[ \t]*\r?\n)?[>›][ \t]+${text}[ \t]*(?:\r?\n(?:[ \t]*|─{4,}[ \t]*))*$`, "iu");
}

// Real 0.165 contextless /status completion replaces the passive footer. This is only the exact selected
// built-in command plus its one sibling and the same typed command; it is never empty-composer readiness.
const statusAutocomplete = /(?:^|\n)[>›][ \t]+\/status[ \t]{2,}show current session configuration and token usage[ \t]*\n[ \t]+\/statusline[ \t]{2,}configure which items appear in the status line[ \t]*\n(?:[ \t]*\n){0,3}[>›][ \t]+\/status[ \t]*(?:\n[ \t]*)*$/u;
export function isCodexStatusAutocompleteComposer(pane: string): boolean {
  const text = pane.replace(/\r/g, "");
  return statusAutocomplete.test(text)
    && [...text.matchAll(/^[>›][ \t]+\/[a-z][a-z-]*[ \t]{2,}\S.*$/gmu)].length === 1
    && [...text.matchAll(/^[ \t]+\/statusline[ \t]{2,}configure which items appear in the status line[ \t]*$/gmu)].length === 1;
}

/**
 * M-4156: from 0.174 Codex rules its composer — a `────` row directly above the `›` row and one directly below the
 * composer's last row (codex-rs/tui bottom_pane/chat_composer.rs: the composer block gets `Borders::TOP | BOTTOM` when the
 * user-message style has no background and the terminal palette has a gray). The rows carry no state; the readers were
 * built on the unruled layout, so they drop exactly these two rows and nothing else. A rule anywhere else (a transcript
 * line of dashes, one that is not next to a column-zero `›` row) stays, and an assistant cannot paint a column-zero `›`.
 */
export const CODEX_COMPOSER_RULE_ROW = String.raw`─{4,}[ \t]*`;
const ruleRow = new RegExp(`^${CODEX_COMPOSER_RULE_ROW}$`, "u");
export function stripCodexComposerRules(rows: readonly string[]): string[] {
  const drop = new Set<number>();
  for (let i = 0; i < rows.length; i++) {
    if (!/^[›>]/.test(rows[i])) continue;
    if (i > 0 && ruleRow.test(rows[i - 1])) drop.add(i - 1);
    // The composer's wrapped or blank continuation rows, then its bottom rule.
    let j = i + 1;
    while (j < rows.length && (rows[j].trim() === "" || /^[ \t]/.test(rows[j]))) j++;
    if (j < rows.length && ruleRow.test(rows[j])) drop.add(j);
  }
  return drop.size ? rows.filter((_, i) => !drop.has(i)) : [...rows];
}
/** The pane's rows (CR dropped) without the 0.174 composer rules: the shape every Codex row reader was built on. */
export function codexPaneRows(pane: string): string[] {
  return stripCodexComposerRules(pane.replace(/\r/g, "").split("\n"));
}
