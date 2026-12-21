/**
 * M-4269: AgEnD's own PreToolUse guard for Claude Code instances (fleet rule 00e0086b).
 *
 * Claude Code's built-in dangerous-command check covers `rm` only. A Sonnet 5.5 agent ran `cd $Q; find . -type f -delete`
 * with $Q empty and wiped a home directory; nothing flagged it. This hook denies two forms before they run:
 *   - `find … -delete` and `find … -exec|-execdir|-ok|-okdir rm|unlink …`;
 *   - `cd`/`pushd` whose target starts with a variable that may be empty (`$X`, `"$X"`, `${X}`, `$1`, `${X:-}` …),
 *     anywhere in the command (after `;`, `&&`, `|`, inside `( )`, `$( )`, backticks, `bash -c`, `eval`).
 * `${X:?}`, a literal path and an ordinary `find` are allowed.
 * M-4433 (user rule 12-12; Claude's own "Dangerous rmdir operation on '.'" prompt held a subagent for 13 minutes): a delete
 * whose target depends on a `cd` in the same command — `rm`/`rmdir`/`unlink` after a `cd`/`pushd`, or `rmdir .` — is denied
 * too ("cd-delete"), before Claude asks. Run the `cd` on its own, then delete with literal paths.
 *
 * The hook is written into the instance's own --settings file (claude-settings.json), never ~/.claude or a project's
 * settings, so the person's own hooks keep running beside it. It must never break the agent: bad input, a parse
 * surprise or a crash allows the command and appends one line to the instance's danger-guard.log (never the command).
 */
import { appendFileSync, statSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** "too-deep": nesting past 8 levels was not scanned; the hook allows it and logs that (no decision). */
export type DangerGuardHit = { rule: "find-delete" | "cd-delete" | "cd-variable" | "too-deep" };

/**
 * Self-contained on purpose: the hook script embeds this function's source (`toString()`), so it may not refer to
 * anything outside its own body — no imports, no module constants, no helpers declared elsewhere.
 */
export function analyzeShellCommand(source: unknown, depth = 0): DangerGuardHit | null {
  if (typeof source !== "string") return null;
  if (depth > 8) return { rule: "too-deep" };
  type Word = { text: string; lead: "none" | "unguarded" | "guarded" | "literal"; started: boolean; sole?: string };
  const src = source, n = src.length;
  const nested: string[] = [];
  const commands: Word[][] = [];
  let words: Word[] = [];
  let w: Word | null = null;
  let skipNext = false; // the word after a redirection operator is its target, not an argument
  const heredocs: { tag: string; strip: boolean }[] = [];
  const word = (): Word => { if (!w) w = { text: "", lead: "none", started: false }; return w; };
  const lit = (s: string) => { const x = word(); if (!x.started) { x.started = true; x.lead = "literal"; } x.sole = undefined; x.text += s; };
  const endWord = () => {
    if (w) { if (skipNext) skipNext = false; else words.push(w); w = null; }
  };
  const endCommand = () => { endWord(); if (words.length) commands.push(words); words = []; };
  const basename = (s: string) => { const parts = s.split(/[\\/]/); return parts[parts.length - 1] ?? ""; };
  // Index just past the matching close for an opener at `start` (after "$(" or "${"), honouring quotes and nesting.
  const matchClose = (start: number, open: string, close: string): number => {
    let level = 1, k = start;
    while (k < n) {
      const c = src[k]!;
      if (c === "\\") { k += 2; continue; }
      if (c === "'" && open === "(") { const e = src.indexOf("'", k + 1); k = e < 0 ? n : e + 1; continue; }
      if (c === "\"") {
        k++;
        while (k < n && src[k] !== "\"") k += src[k] === "\\" ? 2 : 1;
        k++; continue;
      }
      if (c === open) level++;
      else if (c === close && --level === 0) return k + 1;
      k++;
    }
    return n;
  };
  // A parameter expansion: "unguarded" when it may expand to nothing, "guarded" when it cannot ("${X:?}", "$$", …).
  const paramKind = (body: string): "unguarded" | "guarded" => {
    if (/^(?:[A-Za-z_][A-Za-z0-9_]*|[0-9]+|[@*]):\?/.test(body)) return "guarded";
    // Only the colon forms replace an empty value as well as an unset one ("${X-d}" keeps a set-but-empty X), and only
    // a fallback that starts with a literal character can't itself be empty.
    const dflt = /^(?:[A-Za-z_][A-Za-z0-9_]*|[0-9]+):[-=](.+)$/s.exec(body);
    if (dflt && /^[^$`"'\\\s]/.test(dflt[1]!)) return "guarded";
    // $#, $$, $? and $- always expand to something; $! is empty until a background job has run.
    if (/^[#$?-]$/.test(body)) return "guarded";
    return "unguarded";
  };
  const expansion = (kind: "unguarded" | "guarded" | "literal", raw: string) => {
    const x = word();
    // "sole": the word is exactly one expansion and nothing else (quotes aside), e.g. `$HOME` or `"$HOME"`.
    if (!x.started) { x.started = true; x.lead = kind; x.sole = raw; } else x.sole = undefined;
    x.text += raw;
  };
  // Reads a "$…" at i; returns the index after it.
  const dollar = (i: number): number => {
    const next = src[i + 1];
    if (next === "(") {
      if (src[i + 2] === "(") { const e = matchClose(i + 3, "(", ")"); const e2 = src[e] === ")" ? e + 1 : e; expansion("literal", src.slice(i, e2)); return e2; }
      const e = matchClose(i + 2, "(", ")");
      nested.push(src.slice(i + 2, e - 1));
      expansion("literal", src.slice(i, e));
      return e;
    }
    if (next === "{") {
      const e = matchClose(i + 2, "{", "}");
      expansion(paramKind(src.slice(i + 2, e - 1)), src.slice(i, e));
      return e;
    }
    if (next === "'") { // $'…' is a literal (ANSI-C quoting)
      let k = i + 2, s = "";
      while (k < n && src[k] !== "'") { if (src[k] === "\\") { s += src[k + 1] ?? ""; k += 2; } else s += src[k++]; }
      lit(s); return k + 1;
    }
    const m = /^(?:[A-Za-z_][A-Za-z0-9_]*|[0-9]|[@*#$!?-])/.exec(src.slice(i + 1, i + 65));
    if (!m) { lit("$"); return i + 1; }
    expansion(paramKind(m[0]), "$" + m[0]);
    return i + 1 + m[0].length;
  };
  const backtick = (i: number): number => {
    let k = i + 1, inner = "";
    while (k < n && src[k] !== "`") { if (src[k] === "\\" && k + 1 < n) { inner += src[k + 1]; k += 2; } else inner += src[k++]; }
    nested.push(inner);
    expansion("literal", "`" + inner + "`");
    return k + 1;
  };
  const skipHeredocs = (i: number): number => { // i is just past a newline
    let k = i;
    while (heredocs.length) {
      const { tag, strip } = heredocs.shift()!;
      for (;;) {
        if (k >= n) return n;
        const e = src.indexOf("\n", k), line = src.slice(k, e < 0 ? n : e);
        k = e < 0 ? n : e + 1;
        if ((strip ? line.replace(/^\t+/, "") : line) === tag) break;
      }
    }
    return k;
  };
  let i = 0;
  while (i < n) {
    const c = src[i]!;
    if (c === "\\") { if (src[i + 1] === "\n") { i += 2; continue; } lit(src[i + 1] ?? ""); i += 2; continue; }
    if (c === "'") { const e = src.indexOf("'", i + 1); const end = e < 0 ? n : e; lit(src.slice(i + 1, end)); word(); i = end + 1; continue; }
    if (c === "\"") {
      word(); i++;
      while (i < n && src[i] !== "\"") {
        const d = src[i]!;
        if (d === "\\" && i + 1 < n && "$`\"\\\n".includes(src[i + 1]!)) { if (src[i + 1] !== "\n") lit(src[i + 1]!); i += 2; continue; }
        if (d === "$") { i = dollar(i); continue; }
        if (d === "`") { i = backtick(i); continue; }
        lit(d); i++;
      }
      if (!w) word(); w!.started = true; if (w!.lead === "none") w!.lead = "literal";
      i++; continue;
    }
    if (c === "$") { i = dollar(i); continue; }
    if (c === "`") { i = backtick(i); continue; }
    if (c === "#" && !w) { const e = src.indexOf("\n", i); i = e < 0 ? n : e; continue; }
    if (c === "\n") { endCommand(); i = skipHeredocs(i + 1); continue; }
    if (c === ";" || c === "&" || c === "|" || c === "(" || c === ")") { endCommand(); i++; continue; }
    if (c === "<" || c === ">") {
      // A numeric fd prefix ("2>") belongs to the operator, not the previous word.
      const pending = w as Word | null;
      if (pending && /^[0-9]+$/.test(pending.text) && pending.lead === "literal") w = null; else endWord();
      if (src.startsWith("<<<", i)) { i += 3; skipNext = true; continue; }
      if (src.startsWith("<<", i)) {
        let k = i + 2; const strip = src[k] === "-"; if (strip) k++;
        while (src[k] === " " || src[k] === "\t") k++;
        const m = /^(['"]?)([^\s;&|<>()'"]+)\1/.exec(src.slice(k));
        if (m) { heredocs.push({ tag: m[2]!, strip }); i = k + m[0].length; continue; }
        i = k; continue;
      }
      i++;
      if (src[i] === ">" || src[i] === "&" || src[i] === "|") i++;
      if (src[i - 1] === "&" && /[0-9-]/.test(src[i] ?? "")) { while (/[0-9-]/.test(src[i] ?? "")) i++; continue; }
      skipNext = true; continue;
    }
    if (c === " " || c === "\t" || c === "\r") { endWord(); i++; continue; }
    lit(c); i++;
  }
  endCommand();

  const KEYWORDS = new Set(["{", "}", "!", "if", "then", "else", "elif", "fi", "do", "done", "while", "until", "time", "in", "esac"]);
  const SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh", "ash", "mksh", "busybox"]);
  // A find delete anywhere wins over a cd: it is the destructive part, and its reason says not to rewrite it.
  let cdHit = false;
  let deep = false;
  // M-4433: a cd/pushd seen earlier in this command, and a delete whose target depends on it (or `rmdir .`).
  let sawCd = false, deleteHit = false;
  const take = (hit: DangerGuardHit | null): boolean => { if (hit?.rule === "cd-variable") cdHit = true; if (hit?.rule === "cd-delete") deleteHit = true; if (hit?.rule === "too-deep") deep = true; return hit?.rule === "find-delete"; };
  for (let cmd of commands) {
    // Strip leading keywords, assignments and wrappers to reach the real command name.
    for (let guard = 0; guard < 32 && cmd.length; guard++) {
      const first = cmd[0]!, t = first.text, name = basename(t);
      if (KEYWORDS.has(t) || (/^[A-Za-z_][A-Za-z0-9_]*\+?=/.test(t) && first.lead === "literal")) { cmd = cmd.slice(1); continue; }
      if (name === "sudo" || name === "doas" || name === "env" || name === "command" || name === "builtin" || name === "exec"
        || name === "nohup" || name === "nice" || name === "ionice" || name === "stdbuf" || name === "timeout" || name === "xargs") {
        let k = 1;
        const takesArg = name === "sudo" ? /^-[ugCDhpRrTt]$/ : name === "nice" || name === "ionice" ? /^-[ncp]$/ : name === "timeout" ? /^-[sk]$/
          : name === "env" ? /^-[uSC]$/ : name === "xargs" ? /^-[IiLlnPsdEa]$/ : /^$/;
        while (k < cmd.length && /^-/.test(cmd[k]!.text)) { if (takesArg.test(cmd[k]!.text)) k++; k++; }
        if (name === "env") while (k < cmd.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(cmd[k]!.text)) k++;
        if (name === "timeout" && k < cmd.length) k++; // the duration
        if (name === "nice" && k < cmd.length && /^-?[0-9]+$/.test(cmd[k]!.text)) k++;
        cmd = cmd.slice(k); continue;
      }
      if (name === "busybox" && cmd.length > 1) { cmd = cmd.slice(1); continue; }
      break;
    }
    if (!cmd.length) continue;
    const name = basename(cmd[0]!.text);
    if (name === "find" || name === "gfind") {
      // Walk find's own grammar so an operand spelled "-delete" (a -name pattern, a -printf format) is not an action:
      // leading options, then the start paths, then the expression, consuming each primary's operands.
      const ONE = new Set(["-name", "-iname", "-path", "-ipath", "-wholename", "-iwholename", "-regex", "-iregex", "-lname",
        "-ilname", "-newer", "-anewer", "-cnewer", "-perm", "-type", "-xtype", "-user", "-group", "-uid", "-gid", "-size",
        "-mtime", "-mmin", "-atime", "-amin", "-ctime", "-cmin", "-links", "-inum", "-samefile", "-maxdepth", "-mindepth",
        "-fstype", "-used", "-printf", "-fprint", "-fprint0", "-fls", "-context", "-regextype", "-files0-from"]);
      let k = 1;
      while (k < cmd.length && /^-[HLP]$|^-O[0-9]*$|^-D$/.test(cmd[k]!.text)) { k += cmd[k]!.text === "-D" || cmd[k]!.text === "-O" ? 2 : 1; }
      while (k < cmd.length && !/^[-(!),]/.test(cmd[k]!.text)) k++;
      while (k < cmd.length) {
        const t = cmd[k]!.text;
        if (t === "-delete") return { rule: "find-delete" };
        if (t === "-exec" || t === "-execdir" || t === "-ok" || t === "-okdir") {
          const run = k + 1 < cmd.length ? basename(cmd[k + 1]!.text) : "";
          if (run === "rm" || run === "unlink") return { rule: "find-delete" };
          k += 2;
          while (k < cmd.length && cmd[k]!.text !== ";" && !(cmd[k]!.text === "+" && cmd[k - 1]!.text === "{}")) k++;
          k++; continue;
        }
        k += t === "-fprintf" ? 3 : ONE.has(t) || /^-newer[aBcmt][aBcmt]$/.test(t) ? 2 : 1;
      }
    }
    if (name === "rm" || name === "rmdir" || name === "unlink") {
      if (sawCd || (name === "rmdir" && cmd.slice(1).some(x => x.lead === "literal" && /^\.\/*$/.test(x.text)))) deleteHit = true;
    }
    if (name === "cd" || name === "pushd") {
      sawCd = true;
      let k = 1;
      while (k < cmd.length && /^(?:-[LPe@]*|--)$/.test(cmd[k]!.text) && cmd[k]!.lead === "literal") { const t = cmd[k]!.text; k++; if (t === "--") break; }
      const target = cmd[k];
      // Leader 12-09 (rule 00e0086b): a bare `cd $HOME` / `cd $PWD` has no harm path (an empty cd goes home anyway).
      // A subpath such as "$HOME/x" is still denied without :?.
      const bare = target?.sole === "$HOME" || target?.sole === "${HOME}" || target?.sole === "$PWD" || target?.sole === "${PWD}";
      if (target && target.lead === "unguarded" && !bare) cdHit = true;
    }
    if (SHELLS.has(name)) {
      for (let k = 1; k < cmd.length; k++) {
        const t = cmd[k]!.text;
        if (!/^-/.test(t)) break;
        if (/^-[A-Za-z]*c[A-Za-z]*$/.test(t) && k + 1 < cmd.length) { if (take(analyzeShellCommand(cmd[k + 1]!.text, depth + 1))) return { rule: "find-delete" }; break; }
      }
    }
    if (name === "eval") {
      if (take(analyzeShellCommand(cmd.slice(1).map(x => x.text).join(" "), depth + 1))) return { rule: "find-delete" };
    }
  }
  for (const inner of nested) if (take(analyzeShellCommand(inner, depth + 1))) return { rule: "find-delete" };
  // An unguarded cd keeps its own reason (it says how to guard the variable); a delete after a literal cd is cd-delete.
  return cdHit ? { rule: "cd-variable" } : deleteHit ? { rule: "cd-delete" } : deep ? { rule: "too-deep" } : null;
}

/** What the agent reads when the hook denies a command (leader copy). */
export const CLAUDE_DANGER_GUARD_REASONS: Record<"find-delete" | "cd-delete" | "cd-variable", string> = {
  "find-delete": "AgEnD's safety guard denied this command: `find` with `-delete` or `-exec rm` can remove far more than you meant. The person did not decline it, and it did not run. Do not rewrite it to get past the guard. If the files still need to go, move them to the trash or recycle bin, or ask the person to run the command themselves.",
  "cd-delete": "AgEnD's safety guard denied this command: it deletes after changing directory in the same command (`cd … && rm …`, or `rmdir .`), so what it removes depends on where the `cd` landed. The person did not decline it, and it did not run. Do not rewrite it to get past the guard. Run the `cd` on its own and check `pwd`, then delete with literal paths in a separate command, or ask the person to run it.",
  "cd-variable": "AgEnD's safety guard denied this command: it runs `cd` on a variable that may be empty, which can send `cd` to your home folder or to a place you didn't mean. The person did not decline it, and it did not run. Use `cd \"${VAR:?}\"` or a literal path, run the `cd` on its own, check `pwd`, and then continue.",
};

/** The static fallback (a notice that cannot be built): code-owned, never the command. */
export const CLAUDE_DANGEROUS_COMMAND_BLOCKED_NOTICE =
  "[system:dangerous-command-blocked]\nAgEnD's safety guard automatically denied your last dangerous command. The person did not decline it, and it did not run. Do not retry it or rewrite it to get past the guard: a literal path is denied as well. If the files still need to go, move them to the trash or recycle bin, or ask the person to run the command themselves.";

const LOG_CAP = 256 * 1024;

/** The hook program. Node only, no dependencies; any failure ends in "allow" (exit 0, no decision on stdout). */
export function claudeDangerGuardScript(logPath: string): string {
  return [
    "#!/usr/bin/env node",
    "\"use strict\";",
    "// AgEnD dangerous-command guard (M-4269). Generated; rewritten at every launch.",
    "// esbuild's keepNames (tsx, vitest) wraps inner functions in __name(); the source copied below may carry those calls.",
    "var __name = (target) => target;",
    `const analyzeShellCommand = ${analyzeShellCommand.toString()};`,
    `const REASONS = ${JSON.stringify(CLAUDE_DANGER_GUARD_REASONS)};`,
    `const LOG = ${JSON.stringify(logPath)}, LOG_CAP = ${LOG_CAP};`,
    "function log(line) {",
    "  try { const fs = require('fs');",
    "    try { if (fs.statSync(LOG).size > LOG_CAP) fs.renameSync(LOG, LOG + '.1'); } catch {}",
    "    fs.appendFileSync(LOG, new Date().toISOString() + ' ' + line + '\\n'); } catch {}",
    "}",
    "function decide(input) {",
    "  let data; try { data = JSON.parse(input); } catch { log('allow: unreadable hook input'); return null; }",
    "  if (!data || data.tool_name !== 'Bash') return null;",
    "  const command = data.tool_input && data.tool_input.command;",
    "  if (typeof command !== 'string') { log('allow: Bash input without a command'); return null; }",
    "  let hit; try { hit = analyzeShellCommand(command, 0); } catch (e) { log('allow: guard error ' + String(e && e.message || e).slice(0, 200) + ' (command length ' + command.length + ')'); return null; }",
    "  if (hit && hit.rule === 'too-deep') { log('allow: nested more than 8 levels deep, not scanned'); return null; }",
    "  if (!hit || !REASONS[hit.rule]) return null;",
    "  log('deny: ' + hit.rule);",
    "  return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: REASONS[hit.rule] } };",
    "}",
    "if (require.main === module) {",
    "  let input = '';",
    "  process.stdin.setEncoding('utf8');",
    "  process.stdin.on('data', d => { input += d; });",
    "  process.stdin.on('error', () => { log('allow: stdin error'); process.exit(0); });",
    "  process.stdin.on('end', () => {",
    "    try { const out = decide(input); if (out) process.stdout.write(JSON.stringify(out)); }",
    "    catch (e) { log('allow: hook error ' + String(e && e.message || e).slice(0, 200)); }",
    "    process.exitCode = 0;",
    "  });",
    "} else module.exports = { analyzeShellCommand, decide };",
    "",
  ].join("\n");
}

const quote = (s: string, platform: NodeJS.Platform) =>
  platform === "win32" ? `"${s.replace(/"/g, "\"\"")}"` : `'${s.replace(/'/g, "'\\''")}'`;

/**
 * Writes danger-guard.js into the instance dir and returns the command that runs it (`'<node>' '<script>'`).
 * Shared by the Claude and Codex backends. Never throws: if the script can't be written, it returns undefined,
 * the instance starts without the guard and danger-guard.log says why.
 */
export function writeDangerGuardScript(instanceDir: string, execPath = process.execPath, platform: NodeJS.Platform = process.platform):
  string | undefined {
  const scriptPath = join(instanceDir, "danger-guard.js"), logPath = join(instanceDir, "danger-guard.log");
  try {
    // Run as `node <script>`, so no exec bit; a temp file and a rename, so the CLI never reads a half-written script.
    const temp = `${scriptPath}.${process.pid}.tmp`;
    writeFileSync(temp, claudeDangerGuardScript(logPath), { mode: 0o644 });
    renameSync(temp, scriptPath);
  } catch (e) {
    logDangerGuard(instanceDir, `not installed: ${String((e as Error)?.message ?? e).slice(0, 200)}`);
    return undefined;
  }
  return `${quote(execPath, platform)} ${quote(scriptPath, platform)}`;
}

/** One line in the instance's danger-guard.log (capped, one `.1` rollover). Never throws. */
export function logDangerGuard(instanceDir: string, line: string): void {
  const logPath = join(instanceDir, "danger-guard.log");
  try {
    try { if (statSync(logPath).size > LOG_CAP) renameSync(logPath, logPath + ".1"); } catch { /* none yet */ }
    appendFileSync(logPath, `${new Date().toISOString()} ${line}\n`);
  } catch { /* best effort */ }
}

/** Writes danger-guard.js and returns the `hooks` entry for claude-settings.json, or undefined (see writeDangerGuardScript). */
export function writeClaudeDangerGuard(instanceDir: string, execPath = process.execPath, platform: NodeJS.Platform = process.platform):
  Record<string, unknown> | undefined {
  const command = writeDangerGuardScript(instanceDir, execPath, platform);
  if (!command) return undefined;
  return { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command, timeout: 10 }] }] };
}
