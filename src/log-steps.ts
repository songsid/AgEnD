import { parseClaudeModelRecord, type ModelSwitch } from "./claude-model-observation.js";
/**
 * #1218: an instance's work, step by step, for the web Log tab (紀錄) — the step model and the per-backend parsers.
 * Design: issue #1218 comment 6142912335 and the user's decisions after it; docs/design/1218-live-activity.md.
 *
 * A parser turns one backend's transcript records, in file order, into steps: what a person asked (user), what the
 * agent said (assistant — never its thinking), each tool call with its arguments and, once seen, its result (an
 * update of the same step, by id), errors, and where a turn ended. Every string a step carries is masked and
 * bounded HERE, before it leaves this module: known secret shapes and long mixed-case opaque tokens are masked (the
 * user's decision: only actual secret values are hidden, nothing by category), and text is cut with the count of what
 * was cut, so the page can say so. The page renders words from the structured fields (kind, cat, subject), so the
 * labels follow its language.
 *
 * File reads are async: `readTailRecords` for Log/backfill, `readStartupTailRecords` for a bounded metadata look.
 */
import { open, type FileHandle } from "node:fs/promises";
import { LINE_MAX_BYTES, LONG_HEAD_BYTES, boundaryBefore, openTranscript, type LongLine } from "./transcript-jsonl.js";
import { redactSecrets, shellProgramName, type ToolProgressLevel } from "./tool-progress.js";

export type StepKind = "user" | "assistant" | "thinking" | "tool" | "error" | "turn_end" | "state" | "permission";
/** What a tool call does, for its icon and words on the page. */
export type StepCat = "read" | "edit" | "search" | "run" | "web" | "mcp" | "agent" | "plan" | "message" | "other";
export type StepStatus = "running" | "done" | "failed" | "interrupted";

export interface LogStep {
  /**
   * Stable for the step's life, and the same whichever range of the transcript is parsed: a tool call's own id, or
   * `o<byte offset of its record>.<n>`. A later emission with the same id updates it (a call, then its result) — the
   * page merges it into what it shows.
   */
  id: string;
  /** The turn it belongs to: the transcript's own id for it (claude: the prompt record's uuid; codex: turn_id); "" before the first. */
  turn: string;
  /** When the record was written (ms), or 0 when the record has no time. */
  ts: number;
  kind: StepKind;
  /** tool: the CLI's tool name ("Bash", "exec_command", "fs_read"). */
  tool?: string;
  cat?: StepCat;
  /** tool: what it acts on — a path, a command, a pattern, `server:tool` — masked, ≤ SUBJECT_MAX. */
  subject?: string;
  /** tool: its arguments as text (JSON or the command), masked, ≤ INPUT_MAX — the page shows it on demand. */
  input?: string;
  inputCut?: number;
  status?: StepStatus;
  durationMs?: number;
  exitCode?: number;
  /** user / assistant / error text, or a tool's result, masked and cut (≤ TEXT_MAX / RESULT_MAX). */
  body?: string;
  /** Characters cut from `body` (0 or absent: nothing), or the bytes of a result too long to read (`bodyBytes`). */
  bodyCut?: number;
  bodyBytes?: number;
  /** state: what happened ("compacted"); error: a status code; permission: the chosen option's name once answered ("cancelled" when the turn was). */
  note?: string;
  /** tool (#3731, `cli_adapter: acp`): the CLI asked to run it and AgEnD's policy allowed it (`skipPermissions`), not a person. */
  auto?: boolean;
  /** AGEND-181: what ties this step to a row of the chat ledger (see StepAnchor). Only user steps and `reply` calls carry one. */
  anchor?: StepAnchor;
  /**
   * assistant (`cli_adapter: acp`): this text went to the chat as a bubble (AgEnD sent the turn's closing text as the reply,
   * the agent having used no `reply` tool). The bubble is the text's place; the chat's activity block does not repeat it.
   */
  sent?: true;
  modelSwitch?: ModelSwitch;
  servedModel?: string;
  /**
   * permission: the choices the CLI offered (#3731, `cli_adapter: acp`). The page offers Allow (the `allow_once` one) and
   * Deny (`reject_once`), never an `*_always` choice; the step's `id` is the request id the answer names.
   */
  options?: { id: string; name: string; kind: "allow_once" | "allow_always" | "reject_once" | "reject_always" }[];
  /**
   * M-3541: a subagent the call started in the background (Claude Code's `async_launched` result). The call itself is
   * done; the subagent's own running/done is the chat's Subagents row, so the page says "started in the background".
   */
  background?: true;
}

/**
 * AGEND-181: the anchors a transcript already holds for the chat (no timing needed). A user step carries the ids AgEnD
 * wrote into the delivered prompt (`[agend-human-id:…]`, `(message_id: … | verification_id: …)`); a `reply` tool call
 * carries the start of its text (masked, ≤ ANCHOR_TEXT) and — once its result is seen — the `messageId` the reply was
 * given. The page joins steps to chat rows by these, exact id first (chat-activity-groups.js).
 */
export interface StepAnchor { messageId?: string; humanId?: string; replyText?: string }
export const ANCHOR_TEXT = 200;

export const SUBJECT_MAX = 300;
export const INPUT_MAX = 2000;
export const TEXT_MAX = 4000;
export const RESULT_MAX = 4000;

/* ------------------------------------------------------------------ masking and bounds */

/**
 * A run of 32+ token characters that mixes upper case, lower case and digits — the shape of a base64/random secret.
 * Git SHAs and UUIDs (lower-case hex), long instance names and paths (which have "/") are not masked.
 */
const OPAQUE = /(?<![A-Za-z0-9_+=-])[A-Za-z0-9_+=-]{32,}(?![A-Za-z0-9_+=-])/g;
function looksOpaque(s: string): boolean { return /[a-z]/.test(s) && /[A-Z]/.test(s) && /[0-9]/.test(s); }

/** A name that holds a secret: any identifier containing one of these words (DB_PASSWORD, apiKey, "client_secret"…). */
const SECRET_WORD = "(?:password|passwd|secret|token|api[_-]?key|apikey|access[_-]?key|private[_-]?key|credential)";
// Bounded on both sides: an unbounded name would backtrack over a long run of word characters (quadratic).
const NAME = `[A-Za-z0-9_.-]{0,40}${SECRET_WORD}[A-Za-z0-9_.-]{0,40}`;
/** A whole private key block (also one cut off before its END line). */
const PEM = /-----BEGIN ([A-Z0-9 ]*)PRIVATE KEY-----[\s\S]*?(?:-----END \1PRIVATE KEY-----|$)/g;
/** JSON: "…secret name…": "value" (as a tool's arguments are shown). */
const JSON_SECRET = new RegExp(`("${NAME}"\\s*:\\s*")((?:[^"\\\\]|\\\\.)+)(")`, "gi");
/**
 * A secret's value: in double or single quotes up to the same quote (spaces included — a passphrase,
 * DB_PASSWORD="correct horse battery staple"); in escaped quotes as JSON text writes them (DB_PASSWORD=\"…\", a
 * tool's result that is JSON); else up to whitespace, a quote or one of `stop`.
 */
const VALUE = (stop: string) => `(?:"([^"\\n]*)"|'([^'\\n]*)'|\\\\"((?:[^"\\\\\\n]|\\\\[^"\\n])*)\\\\"|([^\\s${stop}]+))`;
/** `head` and the value masked, quotes kept — unless the value is plain (a number, a boolean, null) or empty. */
function masked(m: string, head: string, d?: string, sq?: string, esc?: string, bare?: string): string {
  const v = d ?? sq ?? esc ?? bare ?? "";
  if (!v.trim() || PLAIN.test(v.trim())) return m;
  return d !== undefined ? `${head}"[REDACTED]"` : sq !== undefined ? `${head}'[REDACTED]'` : esc !== undefined ? `${head}\\"[REDACTED]\\"` : `${head}[REDACTED]`;
}
/** A flag: --password value, --api-key=value. */
const FLAG_SECRET = new RegExp(`(--?${NAME})(\\s+|=)${VALUE("\"'")}`, "gi");
/** An assignment: DB_PASSWORD=value, export TOKEN="value", password: value — the value may hold "/" (AWS keys do). */
const ASSIGN_SECRET = new RegExp(`(^|[^A-Za-z0-9_.-])(${NAME})(\\s*[=:]\\s*)${VALUE("\"'\`,;")}`, "gim");
/**
 * A key given as an argument after its name, with no = or -- (aws configure set aws_secret_access_key …): masked only
 * when it looks like a key — 16+ key characters with a letter and a digit — so prose after the word stays.
 */
const POSITIONAL_SECRET = new RegExp(`(^|[^A-Za-z0-9_.-])(${NAME})([ \\t]+)([A-Za-z0-9/+=_.-]{16,})(?![A-Za-z0-9/+=_.-])`, "gim");
/**
 * The MySQL / MariaDB clients' password glued to `-p` (`mysql -u root -pS3cret shop`): no name, no `=`, so no rule above sees it. Only
 * after one of those commands, only lowercase `-p` followed by a value (`-P3306` is the port; a bare `-p` asks for the password), so
 * `mkdir -p`, `ssh -p 8080` and `-pthread` are left alone. Consumes everything after `-p` up to the next unquoted whitespace (or shell
 * command separator), quotes and escapes included, and bounds scanning to the first 2,000 characters of each line.
 */
const MYSQL_CLIENT_IN_LINE = /\b(?:mysql|mysqldump|mysqladmin|mysqlimport|mysqlshow|mysqlcheck|mariadb|mariadb-dump|mariadb-admin)\b/;
const MYSQL_CLIENT_TOKEN = /(?:^|[/\\'"`])(?:mysql|mysqldump|mysqladmin|mysqlimport|mysqlshow|mysqlcheck|mariadb|mariadb-dump|mariadb-admin)$/;
const MYSQL_MASK_LINE_LIMIT = 2000;

function maskMysqlLine(line: string): string {
  const head = line.length > MYSQL_MASK_LINE_LIMIT ? line.slice(0, MYSQL_MASK_LINE_LIMIT) : line;
  if (!MYSQL_CLIENT_IN_LINE.test(head)) return line;
  const tail = line.length > MYSQL_MASK_LINE_LIMIT ? line.slice(MYSQL_MASK_LINE_LIMIT) : "";
  let out = "";
  let i = 0;
  let inMysqlCmd = false;
  let changed = false;
  while (i < head.length) {
    const ch = head[i]!;
    if (ch === " " || ch === "\t") { out += ch; i++; continue; }
    if (ch === ";" || ch === "|" || ch === "&") { inMysqlCmd = false; out += ch; i++; continue; }
    if (inMysqlCmd && head.startsWith("-p", i) && i + 2 < head.length && !/[\s;|&]/.test(head[i + 2]!)) {
      let j = i + 2;
      let quote: "'" | '"' | "$'" | null = null;
      while (j < head.length) {
        const c = head[j]!;
        if (quote === "'") {
          if (c === "'") quote = null;
          j++;
        } else if (quote === "$'") {
          if (c === "\\" && j + 1 < head.length) j += 2;
          else { if (c === "'") quote = null; j++; }
        } else if (quote === '"') {
          if (c === "\\" && j + 1 < head.length) j += 2;
          else { if (c === '"') quote = null; j++; }
        } else {
          if (c === " " || c === "\t" || c === ";" || c === "|" || c === "&") break;
          if (c === "\\" && j + 1 < head.length) { j += 2; continue; }
          if (c === "$" && head[j + 1] === "'") { quote = "$'"; j += 2; continue; }
          if (c === "'" || c === '"') { quote = c; j++; continue; }
          j++;
        }
      }
      out += "-p[REDACTED]";
      changed = true;
      i = j;
      continue;
    }
    let j = i;
    while (j < head.length) {
      const c = head[j]!;
      if (c === " " || c === "\t" || c === ";" || c === "|" || c === "&") break;
      j++;
    }
    const token = head.slice(i, j);
    if (!inMysqlCmd) {
      const bare = token.replace(/['"`]+$/g, "");
      if (MYSQL_CLIENT_TOKEN.test(bare)) inMysqlCmd = true;
    }
    out += token;
    i = j;
  }
  return changed ? out + tail : line;
}

function maskMysqlPasswords(text: string): string {
  return text.replace(/[^\r\n]+/g, maskMysqlLine);
}
/** A value that is not a secret whatever its name says: a number (max_tokens: 100), a boolean, null. */
const PLAIN = /^(?:-?\d+(?:\.\d+)?|true|false|null|none|\[REDACTED\])$/i;
/**
 * Cookie / Set-Cookie whole headers, including RFC 7230 folded continuation lines and structured Cookie fields
 * (name=value pairs on the same header). Applied before bounds. Same shape as diagnostic-redaction.ts.
 */
const COOKIE_HEADER = /\b(?:cookie|set-cookie)\s*:[^\r\n]*(?:\r?\n[ \t]+[^\r\n]*)*/gi;
/**
 * Quoted JSON/YAML Cookie fields (`"Cookie": "sid=abc123"`) — the header regex stops at a quote before the colon.
 * Closed quotes first (escapes consumed). An opening quote with no unescaped close in this string (a bounded prefix)
 * uses the same escape grammar, including a trailing cut `\`, so later `sid=` pairs are not left visible.
 */
const COOKIE_FIELD = /(["'](?:set-)?cookies?["']\s*[:=]\s*)(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*(?:\\)?|'(?:\\.|[^'\\])*(?:\\)?|[^\s,;&}\]\r\n]+)/gi;

/**
 * Mask secret values in `text` (#1788 review P1: every common way a secret is written, since arguments and results are
 * shown): Cookie / Set-Cookie headers (whole, including folded lines); a private key block; a secret-named JSON field,
 * flag or assignment (any identifier containing password, secret, token, api/access/private key, credential —
 * DB_PASSWORD, "api_key", --password); then the bubble's redactor (known key shapes, Bearer, URL userinfo); then long
 * mixed-case opaque tokens. Numbers, booleans and null are kept. Harmless SHA-like hex is kept.
 */
export function maskSecrets(text: string): string {
  return redactSecrets(maskMysqlPasswords(text
    .replace(COOKIE_HEADER, "[REDACTED]")
    .replace(COOKIE_FIELD, "$1[REDACTED]")
    .replace(PEM, (_m, kind: string) => `-----BEGIN ${kind}PRIVATE KEY----- [REDACTED] -----END ${kind}PRIVATE KEY-----`)
    .replace(JSON_SECRET, (m, a: string, v: string, b: string) => (PLAIN.test(v) ? m : `${a}[REDACTED]${b}`))
    .replace(FLAG_SECRET, (m, k: string, sep: string, d?: string, sq?: string, esc?: string, bare?: string) => masked(m, `${k}${sep}`, d, sq, esc, bare))
    .replace(ASSIGN_SECRET, (m, pre: string, k: string, sep: string, d?: string, sq?: string, esc?: string, bare?: string) => masked(m, `${pre}${k}${sep}`, d, sq, esc, bare))
    .replace(POSITIONAL_SECRET, (m, pre: string, k: string, sep: string, v: string) => (/[A-Za-z]/.test(v) && /\d/.test(v) ? `${pre}${k}${sep}[REDACTED]` : m))))
    .replace(OPAQUE, (m) => (looksOpaque(m) ? "[REDACTED]" : m));
}

/**
 * A secret's quoted value that the end of the text cuts open (#2295 review: a text cut before it reached the index, the
 * web chat's history at 16000 characters): `password="horse battery` with its closing quote gone, which no rule above
 * can see. Masked from the quote to the end — on the safe side even when the quote was never meant to close.
 */
// The value runs to the end without the delimiter that opened it: another kind of quote inside it is part of it
// (password="horse's battery, password='a "b" c, an escaped \"…: anything but \" — and a lone backslash at the very end is
// the closing \" cut in two, still open).
const OPEN_TAIL = new RegExp(`((?:^|[^A-Za-z0-9_.-])(?:--?)?"?${NAME}"?(?:\\s*[=:]\\s*|\\s+))(?:(")[^"\\n]*|(')[^'\\n]*|(\\\\")(?:[^\\\\\\n]|\\\\(?!")[^\\n])*\\\\?)$`, "i");
export function maskOpenSecretTail(text: string): string {
  return text.replace(OPEN_TAIL, (m, head: string, dq?: string, sq?: string, esc?: string) => {
    const open = dq ?? sq ?? esc ?? "";
    return m.length > head.length + open.length ? `${head}${open}[REDACTED]` : m;
  });
}

/** Characters past the limit that are masked with the rest: a secret that crosses the limit is masked whole. */
const MASK_MARGIN = 512;
/**
 * `text` masked and cut to `max` characters (never inside a surrogate pair), with how many were cut. Only the part that
 * can be shown (plus MASK_MARGIN) is masked: a tool result can be megabytes.
 */
export function bounded(text: string, max: number): { text: string; cut: number } {
  const head = text.length > max + MASK_MARGIN ? text.slice(0, max + MASK_MARGIN) : text;
  return cutTo(maskSecrets(head), max, text.length - head.length);
}
/** `text` (already masked) cut to `max` characters, never inside a surrogate pair; `more` characters were dropped before. */
function cutTo(text: string, max: number, more = 0): { text: string; cut: number } {
  if (text.length + more <= max) return { text, cut: 0 };
  let end = Math.min(max, text.length);
  if (/[\uD800-\uDBFF]/.test(text[end - 1] ?? "")) end--;
  return { text: text.slice(0, end), cut: text.length + more - end };
}

const SECRET_KEY = new RegExp(SECRET_WORD, "i");
/** Structured Cookie / Set-Cookie keys (`headers.Cookie`, array-valued `Set-Cookie`). */
const COOKIE_NAME = /^(?:set-)?cookies?$/i;
function redactNamed(x: string): boolean {
  return !!x.trim() && !PLAIN.test(x.trim());
}
/**
 * A tool's arguments masked BEFORE they become JSON text (#1788 review r3): each string is masked as written — in JSON
 * a command's quotes would be escaped (\"…\"), which no text rule should have to undo — and a string under a
 * secret-named key ("password", "api_key") or a Cookie / Set-Cookie key is masked whole unless it is plain. A string
 * longer than can be shown is cut first (`dropped` counts what was cut), so a megabyte file body is not masked in full.
 */
function maskArgs(v: unknown, max: number, dropped: { n: number }, depth = 0): unknown {
  if (typeof v === "string") {
    if (v.length <= max + MASK_MARGIN) return maskSecrets(v);
    dropped.n += v.length - (max + MASK_MARGIN);
    return maskSecrets(v.slice(0, max + MASK_MARGIN));
  }
  if (v === null || typeof v !== "object") return v;
  if (depth >= 32) return "[…]";
  if (Array.isArray(v)) return v.map(x => maskArgs(x, max, dropped, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
    const named = k.length <= 200 && (SECRET_KEY.test(k) || COOKIE_NAME.test(k));
    if (named && typeof x === "string" && redactNamed(x)) out[k] = "[REDACTED]";
    else if (named && COOKIE_NAME.test(k) && Array.isArray(x)) {
      out[k] = x.map(item => typeof item === "string" && redactNamed(item) ? "[REDACTED]" : maskArgs(item, max, dropped, depth + 1));
    } else out[k] = maskArgs(x, max, dropped, depth + 1);
  }
  return out;
}
/** Arguments as JSON text: a string that is JSON (codex's `arguments`) is parsed first, so it is masked the same way. */
function argsText(input: unknown, max: number): { text: string; cut: number } {
  let value = input;
  if (typeof value === "string" && /^\s*[[{]/.test(value)) { try { value = JSON.parse(value); } catch { /* text */ } }
  if (typeof value === "string") return bounded(value, max);
  const dropped = { n: 0 };
  return cutTo(JSON.stringify(maskArgs(value, max, dropped), null, 1) ?? "", max, dropped.n);
}

const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();
function subjectOf(s: unknown): string | undefined {
  if (s == null || s === "") return undefined;
  if (typeof s !== "string") { const t = oneLine(argsText(s, SUBJECT_MAX).text); return t || undefined; }
  const t = oneLine(s);
  return t ? bounded(t, SUBJECT_MAX).text : undefined;
}
export function inputOf(step: LogStep, input: unknown): void {
  if (input == null || input === "") return;
  const b = argsText(input, INPUT_MAX);
  step.input = b.text;
  if (b.cut) step.inputCut = b.cut;
}
export function bodyOf(step: LogStep, text: string, max: number): void {
  const b = bounded(text, max);
  step.body = b.text;
  if (b.cut) step.bodyCut = b.cut;
  else delete step.bodyCut;
}
export const tsOf = (v: unknown): number => { const t = typeof v === "string" ? Date.parse(v) : NaN; return Number.isFinite(t) ? t : 0; };

/* ------------------------------------------------------------------ anchors (AGEND-181) */

/** AgEnD's `reply` tool as each backend names it: `mcp__agend__reply`, `mcp__agend-x__reply`, codex's `agend:reply`, kiro's bare `reply`. */
const REPLY_TOOL = /^(?:mcp__agend[\w-]*__|agend[\w-]*:)?reply$/;
export const isReplyTool = (name: string): boolean => REPLY_TOOL.test(name);
const HUMAN_ID = /^\s*(?:<pasted_content[^>]*>\s*)?\[(?:hid|agend-human-id):(hmsg-[A-Za-z0-9-]{1,80})\]/;
const MESSAGE_ID = /\(message_id:\s*([A-Za-z0-9._:-]{1,80})(?:\s*\|[^)\n]{0,200})?\)/g;
/** The ids in a delivered prompt's text (the last `(message_id: …)` — the trailer AgEnD appends — wins), or undefined. */
export function promptAnchor(text: string): StepAnchor | undefined {
  const humanId = HUMAN_ID.exec(text)?.[1];
  let messageId: string | undefined;
  for (const m of text.matchAll(MESSAGE_ID)) messageId = m[1];
  return humanId || messageId ? { ...(messageId ? { messageId } : {}), ...(humanId ? { humanId } : {}) } : undefined;
}
/** The `messageId` a `reply` call's result names (`{"chatId":"web","messageId":"web-…"}`), or undefined. */
export function replyResultId(text: string): string | undefined {
  return /"messageId"\s*:\s*"([^"\\]{1,80})"/.exec(text)?.[1];
}
/** A `reply` call's anchor from its arguments: the masked start of its text. */
export function replyAnchor(input: unknown): StepAnchor | undefined {
  let v = input;
  if (typeof v === "string" && /^\s*[[{]/.test(v)) { try { v = JSON.parse(v); } catch { return undefined; } }
  const text = v && typeof v === "object" ? (v as Record<string, unknown>).text : undefined;
  return typeof text === "string" && text ? { replyText: bounded(text, ANCHOR_TEXT).text } : undefined;
}
/** A reply's own result, whole: `{"chatId":"web","messageId":"web-…"}` — the shape that tells it from another tool's result. */
const REPLY_RESULT_SHAPE = /\{\s*"chatId"\s*:\s*"[^"\\]{1,80}"\s*,\s*"messageId"\s*:\s*"([^"\\]{1,80})"\s*\}/;
/**
 * `step` is a `reply` call whose result `text` has been seen: its anchor gains the delivered messageId. A result read
 * without its call (the Log's live read started after it: `step.tool` is "") is anchored by the result alone only when
 * it is a reply's complete result (`REPLY_RESULT_SHAPE`) — another tool's result that merely mentions a `chatId` is not —
 * and the page merges it into the call it already shows, by id.
 */
export function replyResult(step: LogStep, text: string): void {
  if (step.kind !== "tool") return;
  let id: string | undefined;
  if (step.tool) { if (!isReplyTool(step.tool)) return; id = replyResultId(text); }
  else id = REPLY_RESULT_SHAPE.exec(text)?.[1];
  if (id) step.anchor = { ...step.anchor, messageId: id };
}

/* ------------------------------------------------------------------ tool calls: what they do */

const MCP = /^mcp__(.+?)__(.+)$/;
/** AgEnD's fleet tools as kiro lists them (bare names). */
const AGEND_BARE: ReadonlySet<string> = new Set(["reply", "react", "edit_message", "send_to_instance", "report_result", "delegate_task",
  "request_information", "list_instances", "describe_instance", "delivery_status", "get_instance_logs", "start_instance", "wake_instance",
  "list_decisions", "post_decision", "create_schedule", "delete_schedule", "list_schedules", "checkout_repo", "release_repo"]);
/** A "tool" that is the model's thinking (kiro's `thinking`): never a step (the user's decision: thinking is never shown). */
export const THINKING_TOOLS: ReadonlySet<string> = new Set(["thinking"]);
/** The category and subject of a tool call, from its name and input. An unknown tool: "other", its name. */
export function describeTool(name: string, input: unknown): { cat: StepCat; subject?: string } {
  const inp = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const mcp = MCP.exec(name);
  if (mcp) {
    const agend = /^agend/.test(mcp[1]!);
    return { cat: agend ? "message" : "mcp", subject: `${mcp[1]}:${mcp[2]}` };
  }
  switch (name) {
    // claude-code
    case "Read": case "NotebookRead": return { cat: "read", subject: subjectOf(inp.file_path ?? inp.notebook_path ?? inp.path) };
    case "Edit": case "MultiEdit": case "Write": case "NotebookEdit": return { cat: "edit", subject: subjectOf(inp.file_path ?? inp.notebook_path ?? inp.path) };
    case "Glob": return { cat: "search", subject: subjectOf(inp.pattern) };
    case "Grep": return { cat: "search", subject: subjectOf([inp.pattern, inp.path].filter(Boolean).join("  in  ")) };
    case "Bash": case "bash": case "shell": case "BashOutput": return { cat: "run", subject: subjectOf(inp.command ?? inp.cmd) };
    case "WebFetch": return { cat: "web", subject: subjectOf(inp.url) };
    case "WebSearch": return { cat: "web", subject: subjectOf(inp.query) };
    case "Task": case "Agent": return { cat: "agent", subject: subjectOf(inp.description ?? inp.subagent_type) };
    case "Skill": return { cat: "other", subject: subjectOf(inp.skill) };
    case "TodoWrite": { const n = Array.isArray(inp.todos) ? inp.todos.length : 0; return { cat: "plan", subject: n ? `${n}` : undefined }; }
    // codex
    case "exec_command": return { cat: "run", subject: subjectOf(inp.cmd ?? inp.command) };
    case "update_plan": return { cat: "plan" };
    case "apply_patch": {
      const text = typeof input === "string" ? input : String(inp.input ?? inp.patch ?? "");
      const files = [...text.matchAll(/^\*\*\* (?:Add|Update|Delete) File: (.+)$/gm)].map((m) => m[1]!.trim());
      return { cat: "edit", subject: subjectOf(files.join(", ")) };
    }
    case "exec": {
      // codex's custom tool: a script driving tools.* — name the tools it calls, else its first line.
      const text = typeof input === "string" ? input : "";
      const calls = [...new Set([...text.matchAll(/\btools\.(\w+)\s*\(/g)].map((m) => m[1]!))];
      return { cat: "run", subject: subjectOf(calls.length ? calls.join(", ") : text.split("\n").find((l) => l.trim()) ?? "") };
    }
    // kiro (classic and TUI names)
    case "fs_read": case "read": { const ops = inp.operations as Array<Record<string, unknown>> | undefined; return { cat: "read", subject: subjectOf(ops?.[0]?.path ?? inp.path) }; }
    case "fs_write": case "write": return { cat: "edit", subject: subjectOf(inp.path ?? inp.file_path) };
    case "execute_bash": case "execute_cmd": return { cat: "run", subject: subjectOf(inp.command) };
    case "grep": return { cat: "search", subject: subjectOf([inp.pattern, inp.path].filter(Boolean).join("  in  ")) };
    case "glob": return { cat: "search", subject: subjectOf(inp.pattern) };
    case "web_fetch": case "web_search": return { cat: "web", subject: subjectOf(inp.url ?? inp.query) };
    case "todo_list": return { cat: "plan", subject: subjectOf(inp.task_list_description) };
    case "task": case "subagent": case "use_subagent": return { cat: "agent", subject: subjectOf(inp.task ?? inp.content) };
    // antigravity (agy)
    case "run_command": return { cat: "run", subject: subjectOf(inp.CommandLine) };
    case "write_file": case "edit_file": return { cat: "edit", subject: subjectOf(inp.Path) };
    case "manage_task": return { cat: "plan", subject: subjectOf(inp.Action) };
    case "search_web": return { cat: "web", subject: subjectOf(inp.query) };
    // grok (and agy's read_file, which names its argument `Path`)
    case "read_file": return { cat: "read", subject: subjectOf(inp.target_file ?? inp.Path ?? inp.path) };
    case "run_terminal_command": case "monitor": return { cat: "run", subject: subjectOf(inp.command) };
    case "search_replace": return { cat: "edit", subject: subjectOf(inp.file_path) };
    case "list_dir": return { cat: "read", subject: subjectOf(inp.target_directory) };
    case "todo_write": { const n = Array.isArray(inp.todos) ? inp.todos.length : 0; return { cat: "plan", subject: n ? `${n}` : undefined }; }
    case "spawn_subagent": return { cat: "agent", subject: subjectOf(inp.description) };
    case "get_command_or_subagent_output": case "kill_command_or_subagent": return { cat: "run", subject: subjectOf(inp.task_id ?? inp.task_ids) };
    case "search_tool": return { cat: "search", subject: subjectOf(inp.query) };
  }
  // AgEnD's own tools, as kiro names them (no mcp__ prefix): messaging, not work.
  if (AGEND_BARE.has(name)) return { cat: "message", subject: subjectOf(inp.target_instance ?? inp.instance_name ?? inp.name) };
  return { cat: "other" };
}

/* ------------------------------------------------------------------ parsers */

/** What a parser gives back for one record: the steps it created or changed (each a complete, latest copy). */
export type Emission = LogStep[];

/** What a parser is asked for beyond the always-shown kinds. */
export interface ParserOpts {
  /** AGEND-181: also emit the model's thinking as `thinking` steps (admin-only: the service sets it per request). */
  thinking?: boolean;
}

export abstract class StepParser {
  constructor(protected readonly opts: ParserOpts = {}) {}
  protected turn = "";
  private open = new Map<string, LogStep>();
  private n = 0;
  /** The byte offset of the record being parsed (-1: unknown), for ids that do not depend on where parsing began. */
  protected at = -1;
  private k = 0;
  /** Steps in the order they were first seen (updated in place). */
  readonly steps: LogStep[] = [];
  protected abstract record(entry: Record<string, unknown>): Emission;
  /** A record too long to parse: what its head still says (by default nothing). */
  protected long(_head: string, _bytes: number): Emission { return []; }

  /** One transcript line (JSON text) or a long line's head: the steps it created or changed. Malformed: none. */
  push(item: string | LongLine, at = -1): Emission {
    this.at = at; this.k = 0;
    if (typeof item !== "string") return this.long(item.head, item.bytes);
    let entry: unknown;
    try { entry = JSON.parse(item); } catch { return []; }
    return entry && typeof entry === "object" ? this.record(entry as Record<string, unknown>) : [];
  }

  protected add(step: Omit<LogStep, "id" | "turn"> & { id?: string }): LogStep {
    const id = step.id ?? (this.at >= 0 ? `o${this.at}.${this.k++}` : `s${++this.n}`);
    const s = { ...step, id, turn: this.turn } as LogStep;
    this.steps.push(s);
    if (s.kind === "tool" && s.status === "running") this.open.set(s.id, s);
    return s;
  }
  protected openTool(id: string): LogStep | undefined { return this.open.get(id); }
  /**
   * The running call `id`, now answered (undefined: its call lay before the range parsed). A result with no call makes its
   * own step — `this.close(id) ?? this.add({ …, status: "done" })` — which is born done, so it is never in `open`:
   * a step left there was re-emitted as `interrupted` at the turn's end, undoing the result.
   */
  protected close(id: string): LogStep | undefined { const s = this.open.get(id); this.open.delete(id); return s; }
  /** A new turn (`key`: the transcript's id for it): every tool still running in the last one is interrupted. */
  protected newTurn(key: string): Emission {
    const out = this.endOpen("interrupted");
    this.turn = key;
    return out;
  }
  protected endOpen(status: StepStatus): Emission {
    const out: LogStep[] = [];
    for (const s of this.open.values()) { s.status = status; out.push({ ...s }); }
    this.open.clear();
    return out;
  }
}

/** A tool result's text: a string, or text blocks joined (an image block says so). */
function resultText(content: unknown): string {
  if (typeof content === "string") return content;
  // An object result is masked before it is JSON text, as arguments are (#1788 review P3).
  if (!Array.isArray(content)) return content == null ? "" : JSON.stringify(maskArgs(content, RESULT_MAX, { n: 0 }));
  return content.map((b) => {
    const blk = b as Record<string, unknown>;
    if (typeof blk.text === "string") return blk.text;
    if (blk.type === "image" || blk.type === "input_image") return "[image]";
    return "";
  }).filter(Boolean).join("\n");
}

/** The start of a JSON string value `"key":"…` in a long line's head, unescaped as far as the head goes. */
function headString(head: string, key: string): string | null {
  const at = head.indexOf(`"${key}":"`);
  if (at < 0) return null;
  let raw = head.slice(at + key.length + 4);
  const end = /(?<!\\)(?:\\\\)*"/.exec(raw);
  if (end) raw = raw.slice(0, end.index + end[0].length - 1);
  raw = raw.replace(/\\u[0-9a-fA-F]{0,3}$|\\$/, "");             // never end inside an escape
  try { return JSON.parse(`"${raw}"`); } catch { return null; }
}

/**
 * claude-code: the JSONL at statusline.json's transcript_path. user: a prompt (string content; `isMeta` records and
 * tool results are not prompts); assistant: `text` (thinking never), `tool_use` (running); a `tool_result` (by
 * `tool_use_id`, `is_error`) completes its call; an API error is an assistant record with `isApiErrorMessage`;
 * `system` `turn_duration` ends a turn, `compact_boundary` is a state.
 */
export class ClaudeStepParser extends StepParser {
  private started = new Map<string, number>();
  protected record(e: Record<string, unknown>): Emission {
    const ts = tsOf(e.timestamp);
    const msg = e.message as Record<string, unknown> | undefined;
    const modelRecord = parseClaudeModelRecord(e);
    if (modelRecord?.kind === "switch") return [this.add({ id: `model:${modelRecord.sessionId}:${modelRecord.id}`, kind: "state", ts, note: `Model switched: ${modelRecord.original} → ${modelRecord.served}`,
      modelSwitch: { id: modelRecord.id, original: modelRecord.original!, served: modelRecord.served,
        cause: modelRecord.cause!, scope: modelRecord.scope!, since: ts } })];
    if (e.type === "system") {
      if (e.subtype === "turn_duration") {
        const out = this.endOpen("interrupted");
        out.push(this.add({ kind: "turn_end", ts, ...(typeof e.durationMs === "number" ? { durationMs: e.durationMs } : {}) }));
        return out;
      }
      if (e.subtype === "compact_boundary") return [this.add({ kind: "state", ts, note: "compacted" })];
      return [];
    }
    if (e.type === "assistant" && e.isApiErrorMessage === true) {
      const s = this.add({ kind: "error", ts, ...(typeof e.apiErrorStatus === "number" ? { note: String(e.apiErrorStatus) } : {}) });
      bodyOf(s, resultText(msg?.content) || String(e.error ?? ""), TEXT_MAX);
      return [s];
    }
    if (!msg || (e.type !== "user" && e.type !== "assistant") || e.isSidechain === true) return [];
    const content = msg.content;
    if (e.type === "user") {
      if (e.isMeta === true) return [];
      if (typeof content === "string") {
        if (!content.trim()) return [];
        const out = this.newTurn(String(e.promptId ?? e.uuid ?? (this.at >= 0 ? `o${this.at}` : "")));
        const cmd = /<command-name>([^<]{1,100})<\/command-name>/.exec(content);
        const anchor = promptAnchor(content);
        const s = this.add({ kind: "user", ts, ...(anchor ? { anchor } : {}) });
        bodyOf(s, cmd ? cmd[1]!.trim() : content, TEXT_MAX);
        out.push(s);
        return out;
      }
      const out: LogStep[] = [];
      const launched = (e.toolUseResult as Record<string, unknown> | undefined)?.status === "async_launched"
        && (e.toolUseResult as Record<string, unknown>).isAsync === true;
      for (const b of Array.isArray(content) ? content : []) {
        const blk = b as Record<string, unknown>;
        if (blk.type === "tool_result" && typeof blk.tool_use_id === "string") out.push(this.result(blk.tool_use_id, resultText(blk.content), blk.is_error === true, ts, undefined, launched));
        else if (blk.type === "text" && typeof blk.text === "string" && blk.text.trim()) {
          const anchor = promptAnchor(blk.text);
          const s = this.add({ kind: "user", ts, ...(anchor ? { anchor } : {}) }); bodyOf(s, blk.text, TEXT_MAX); out.push(s);
        }
      }
      return out;
    }
    const out: LogStep[] = [];
    for (const b of Array.isArray(content) ? content : []) {
      const blk = b as Record<string, unknown>;
      if (blk.type === "text" && typeof blk.text === "string" && blk.text.trim()) {
        const s = this.add({ kind: "assistant", ts, ...(modelRecord?.kind === "served" ? { servedModel: modelRecord.served } : {}) }); bodyOf(s, blk.text, TEXT_MAX); out.push(s);
      } else if (blk.type === "thinking" && this.opts.thinking && typeof blk.thinking === "string" && blk.thinking.trim()) {
        // AGEND-181: the summary Claude Code writes when `showThinkingSummaries` is on (empty otherwise: no step).
        const s = this.add({ kind: "thinking", ts }); bodyOf(s, blk.thinking, TEXT_MAX); out.push(s);
      } else if (blk.type === "tool_use" && typeof blk.id === "string") {
        const name = String(blk.name ?? "tool");
        const anchor = isReplyTool(name) ? replyAnchor(blk.input) : undefined;
        const s = this.add({ id: blk.id, kind: "tool", ts, tool: name, ...describeTool(name, blk.input), status: "running", ...(anchor ? { anchor } : {}) });
        inputOf(s, blk.input);
        if (ts) this.started.set(blk.id, ts);
        out.push(s);
      }
    }
    return out;
  }

  private result(id: string, text: string, isError: boolean, ts: number, bytes?: number, launched = false): LogStep {
    const s = this.close(id) ?? this.add({ id, kind: "tool", ts, tool: "", cat: "other", status: "done" });
    s.status = isError ? "failed" : "done";
    if (launched && !isError && s.cat === "agent") s.background = true;
    const t0 = this.started.get(id); this.started.delete(id);
    if (t0 && ts >= t0) s.durationMs = ts - t0;
    if (bytes !== undefined) { s.bodyBytes = bytes; }
    if (text) { bodyOf(s, text, RESULT_MAX); replyResult(s, text); }
    return { ...s };
  }

  /** A tool result too long to parse (most long claude lines are): its call completes, with the start of its text. */
  protected override long(head: string, bytes: number): Emission {
    if (!head.includes('"type":"tool_result"')) return [];
    const id = /"tool_use_id":"([^"]{1,200})"/.exec(head)?.[1];
    if (!id) return [];
    const ts = tsOf(/"timestamp":"([^"]{10,40})"/.exec(head)?.[1]);
    return [this.result(id, headString(head, "content") ?? "", false, ts, bytes)];
  }
}

/** An `exec` script that sends a reply (`tools.mcp__agend__reply(...)`): its turn has said something. */
const REPLY_IN_SCRIPT = /\btools\.(?:mcp__agend[\w-]*__|agend[\w-]*:)?reply\s*\(/;
/**
 * A codex `user` message that is a person's prompt. 0.15x+ names what each message holds (`content_item_kinds`): `user.text` is
 * the prompt; `agents_md.instructions`, `environments.environment_context` and the like are Codex's own context — one of them
 * is first in every turn and would be taken for the turn's prompt (and the turn would lose its anchor). A rollout without the
 * kinds (older) is judged by its text.
 */
function isPrompt(payload: Record<string, unknown>, text: string): boolean {
  const kinds = (payload.internal_chat_message_metadata_passthrough as Record<string, unknown> | undefined)?.content_item_kinds;
  if (Array.isArray(kinds) && kinds.length) return kinds.includes("user.text");
  return !/^(?:<(?:environment_context|user_instructions|permissions)|# AGENTS\.md instructions)/.test(text.trim());
}
/** A command's argv as the one command it runs: `["/bin/bash", "-lc", "<script>"]` (or powershell's `-Command`) is `<script>`. */
function commandText(cmd: unknown): string {
  if (!Array.isArray(cmd)) return String(cmd ?? "");
  const argv = cmd.map(String);
  const shell = /(?:^|[\\/])(?:bash|sh|zsh|fish|pwsh|powershell)(?:\.exe)?$/i.test(argv[0] ?? "");
  const last = argv[argv.length - 1] ?? "";
  return shell && argv.length >= 3 && /^-[A-Za-z]+$/.test(argv[argv.length - 2] ?? "") ? last : argv.join(" ");
}
/** The command of an `exec` script that runs exactly one `exec_command` (`tools.exec_command({cmd:"npm test"})`), else undefined. */
function scriptCommand(script: string): string | undefined {
  const tools = new Set([...script.matchAll(/\btools\.(\w+)\s*\(/g)].map((m) => m[1]!));
  if (tools.size !== 1 || !tools.has("exec_command")) return undefined;
  const lit = /\btools\.exec_command\s*\(\s*\{\s*["']?cmd["']?\s*:\s*("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\$]|\\.)*`)/.exec(script)?.[1];
  if (!lit) return undefined;
  try { return lit.startsWith('"') ? JSON.parse(lit) as string : lit.slice(1, -1).replace(/\\(['`\\])/g, "$1").replace(/\\n/g, "\n"); } catch { return undefined; }
}
/** A `file:///C:/x/y.png` item path as the path it names. */
const filePath = (u: unknown): string => String(u ?? "").replace(/^file:\/\/\/?(?=[A-Za-z]:|\/)/, "").replace(/^file:\/\//, "");

const CODEX_EXIT = /Process exited with code (-?\d+)/;
const CODEX_WALL = /Wall time: ([\d.]+) seconds/;
/**
 * codex: the rollout JSONL. `response_item`: `message` (user / assistant), `function_call` / `custom_tool_call` /
 * `local_shell_call` (running, by `call_id`) and their `*_output` (exec_command's output says its exit code and wall
 * time); `event_msg`: `task_started` (a turn), `task_complete` / `turn_aborted` (its end), and — on versions that
 * write them — `item_completed` items: CommandExecution (a command, with exit code and duration), McpToolCall,
 * FileChange, Extension (web search). Their AgentMessage / UserMessage duplicate the response items and are not shown twice;
 * reasoning never (only a summary the model chose to write — `encrypted_content` is not read).
 *
 * Codex 0.153–0.167 (real rollouts, #3787) runs every tool through one `exec` custom tool call — a script driving `tools.*` —
 * and writes each tool it ran as an `item_completed` item of its own, with an id that is not the call's. Shown both, an action
 * would be two steps: the item (the thing that was done, with its output) takes over the running `exec` call's step, so there is
 * one step per action (`wrapper`). Further items of the same script are steps of their own.
 *
 * The turn is the `turn_id` every record of it carries, not only `task_started`: a read that begins inside a turn (the newest
 * window after a long `compacted` record, or a poll that picks up mid-turn — each with a fresh parser) still names it, so its
 * steps hang on the same turn as the ones read before.
 */
export class CodexStepParser extends StepParser {
  private started = new Map<string, number>();
  /** The reasoning texts of this turn already shown: `reasoning` and `agent_reasoning` say the same thing twice. */
  private reasoned = new Set<string>();
  /** The `exec` script call of this turn still running whose first tool item has not come yet (that item takes over its step). */
  private wrapper = "";
  /** Script calls whose step an item has taken over: their `custom_tool_call_output` adds nothing. */
  private adopted = new Set<string>();
  /** This turn has said something (a message or a `reply` call): `task_complete` with no last message then is not a failure. */
  private spoke = false;
  /**
   * When a `compacted` record was read while the turn was still unknown (it carries no `turn_id`, and this read began inside the
   * turn: its first record): its time. The note is made once a record names the turn — a step with no turn between two runs of
   * one turn would cut the turn in two for the page.
   */
  private compactedAt: number | null = null;
  /** A compaction happened at `ts`: a `state` step on the turn, or — the turn not known yet — as soon as it is. */
  private compacted(ts: number): Emission {
    if (this.turn) return [this.add({ kind: "state", ts, note: "compacted" })];
    this.compactedAt = ts;
    return [];
  }
  protected record(e: Record<string, unknown>): Emission {
    const p = e.payload as Record<string, unknown> | undefined;
    if (!p) return [];
    // The turn this record belongs to, when this read has not met its `task_started`.
    if (!this.turn) {
      const tid = p.turn_id ?? (p.internal_chat_message_metadata_passthrough as Record<string, unknown> | undefined)?.turn_id;
      if (typeof tid === "string" && tid) this.turn = tid;
    }
    const lead: Emission = this.compactedAt !== null && this.turn ? [this.add({ kind: "state", ts: this.compactedAt, note: "compacted" })] : [];
    if (lead.length) this.compactedAt = null;
    const out = this.codexRecord(e, p);
    return lead.length ? [...lead, ...out] : out;
  }
  private codexRecord(e: Record<string, unknown>, p: Record<string, unknown>): Emission {
    const ts = tsOf(e.timestamp);
    if (e.type === "compacted") return this.compacted(ts);
    if (e.type === "event_msg") {
      if (p.type === "task_started") { this.reasoned.clear(); this.wrapper = ""; this.adopted.clear(); this.spoke = false; return this.newTurn(String(p.turn_id ?? "")); }
      if (p.type === "agent_reasoning" && typeof p.text === "string") return this.reasoning(p.text, ts);
      if (p.type === "task_complete" || p.type === "turn_aborted") {
        const out = this.endOpen("interrupted");
        const s = this.add({ kind: "turn_end", ts, ...(typeof p.duration_ms === "number" ? { durationMs: p.duration_ms } : {}) });
        if (p.type === "turn_aborted") { s.status = "interrupted"; if (typeof p.reason === "string") s.note = p.reason; }
        else if (p.last_agent_message == null && !this.spoke) s.status = "failed";
        out.push(s);
        return out;
      }
      if (p.type === "error" && typeof p.message === "string") { const s = this.add({ kind: "error", ts }); bodyOf(s, p.message, TEXT_MAX); return [s]; }
      if (p.type === "item_completed") return this.item(p.item as Record<string, unknown> | undefined, ts);
      return [];
    }
    if (e.type !== "response_item") return [];
    switch (p.type) {
      case "message": {
        const role = p.role;
        if (role !== "user" && role !== "assistant") return [];
        const text = resultText(p.content);
        if (!text.trim() || (role === "user" && !isPrompt(p, text))) return [];
        if (role === "assistant") this.spoke = true;
        const out: LogStep[] = [];
        const anchor = role === "user" ? promptAnchor(text) : undefined;
        const s = this.add({ kind: role, ts, ...(anchor ? { anchor } : {}) }); bodyOf(s, text, TEXT_MAX); out.push(s);
        return out;
      }
      case "reasoning": {
        // The summary parts (`summary: [{ type: "summary_text", text }]`); `encrypted_content` is not readable and not read.
        const parts = Array.isArray(p.summary) ? p.summary : [];
        return this.reasoning(parts.map((x) => (x && typeof (x as Record<string, unknown>).text === "string" ? (x as { text: string }).text : "")).filter(Boolean).join("\n\n"), ts);
      }
      case "function_call": case "custom_tool_call": case "local_shell_call": {
        const id = String(p.call_id ?? p.id ?? "");
        let input: unknown = p.type === "local_shell_call" ? { command: (p.action as Record<string, unknown> | undefined)?.command } : p.type === "custom_tool_call" ? p.input : p.arguments;
        if (typeof input === "string" && p.type === "function_call") { try { input = JSON.parse(input); } catch { /* keep the text */ } }
        const name = p.type === "local_shell_call" ? "shell" : String(p.name ?? "tool");
        if (Array.isArray((input as Record<string, unknown> | null)?.command)) {
          const cmd = (input as { command: unknown[] }).command;
          input = { ...(input as object), command: cmd.map(String).join(" ") };
        }
        const anchor = isReplyTool(name) ? replyAnchor(input) : undefined;
        if (isReplyTool(name) || (typeof input === "string" && REPLY_IN_SCRIPT.test(input))) this.spoke = true;
        const described = describeTool(name, input);
        // A script that runs one command: the step names the command while it runs (the item that finishes it says the same).
        const one = name === "exec" && typeof input === "string" ? scriptCommand(input) : undefined;
        const s = this.add({ ...(id ? { id } : {}), kind: "tool", ts, tool: name, ...described, ...(one ? { subject: subjectOf(one) } : {}), status: "running", ...(anchor ? { anchor } : {}) });
        inputOf(s, input);
        this.called(id, p.type, name, ts);
        return [s];
      }
      case "function_call_output": case "custom_tool_call_output":
        return this.answered(String(p.call_id ?? ""), resultText(p.output), ts);
    }
    return [];
  }

  /**
   * What a call leaves behind for its output and for the items that may take it over — the one place both the whole record and a
   * long one (`long()`) go through, so a call over the line limit is bookkept exactly as a short one: its start time, and an `exec`
   * script call as the `wrapper` the first item takes over.
   */
  private called(id: string, type: string, name: string, ts: number): void {
    if (ts && id) this.started.set(id, ts);
    if (id && type === "custom_tool_call" && name === "exec") this.wrapper = id;
  }

  /**
   * A call's output (`text`: all of it, or the start of one too long to parse; `bytes`: its size then). An item already took the
   * script's step over (it has the command, its output and its exit code): nothing to add, and above all not a second, nameless
   * step of the same id — the page would lay it over the item's.
   */
  private answered(id: string, text: string, ts: number, bytes?: number): Emission {
    if (id && this.wrapper === id) this.wrapper = "";
    if (id && this.adopted.delete(id)) { this.started.delete(id); return []; }
    const s = this.close(id) ?? this.add({ id: id || undefined, kind: "tool", ts, tool: "", cat: "other", status: "done" });
    const exit = CODEX_EXIT.exec(text), wall = CODEX_WALL.exec(text);
    s.status = (exit && exit[1] !== "0") || /^failed to /.test(text) ? "failed" : "done";
    if (exit) s.exitCode = Number(exit[1]);
    const t0 = this.started.get(id); this.started.delete(id);
    if (wall) s.durationMs = Math.round(Number(wall[1]) * 1000);
    else if (t0 && ts >= t0) s.durationMs = ts - t0;
    if (bytes !== undefined) s.bodyBytes = bytes;
    const out = /\nOutput:\n([\s\S]*)$/.exec(text);
    if (text) { bodyOf(s, out ? out[1]! : text, RESULT_MAX); replyResult(s, text); }
    return [{ ...s }];
  }

  /** AGEND-181: a reasoning summary as a `thinking` step (none unless asked for, empty, or already shown this turn). */
  private reasoning(text: string, ts: number): Emission {
    if (!this.opts.thinking || !text.trim() || this.reasoned.has(text)) return [];
    this.reasoned.add(text);
    const s = this.add({ kind: "thinking", ts }); bodyOf(s, text, TEXT_MAX);
    return [s];
  }

  /**
   * A tool item is the action itself. While an `exec` script call is running with no item yet, the first item takes over its step
   * (same id, the call's start time): one step for the action, not the call and the item. Otherwise it is a step of its own.
   */
  private place(fields: Omit<LogStep, "id" | "turn"> & { id: string }): LogStep {
    const w = this.wrapper && !this.adopted.has(this.wrapper) ? this.openTool(this.wrapper) : undefined;
    if (!w) return this.add(fields);
    this.close(w.id);
    this.adopted.add(w.id);
    this.started.delete(w.id);
    delete w.input; delete w.inputCut; delete w.body; delete w.bodyCut; delete w.bodyBytes; delete w.exitCode; delete w.durationMs; delete w.subject; delete w.anchor;
    // The page merges a later answer over the step it already holds (`{ ...held, ...new }`): a key the item does not say is kept
    // from the script's step. So the keys the script's step had are always said here (empty when the item has none).
    Object.assign(w, { input: "", subject: "" }, fields, { id: w.id, ts: w.ts || fields.ts });
    return w;
  }

  private item(it: Record<string, unknown> | undefined, ts: number): Emission {
    if (!it || typeof it.id !== "string") return [];
    const dur = it.duration as { secs?: number; nanos?: number } | undefined;
    const durationMs = dur && typeof dur.secs === "number" ? dur.secs * 1000 + Math.round((dur.nanos ?? 0) / 1e6) : undefined;
    const failed = it.status === "failed" || (typeof it.exit_code === "number" && it.exit_code !== 0);
    const base = { id: it.id, kind: "tool" as const, ts, status: (failed ? "failed" : "done") as StepStatus, ...(durationMs !== undefined ? { durationMs } : {}) };
    const put = (fields: Omit<LogStep, "id" | "turn"> & { id: string }): LogStep => this.place(fields);
    const out = (s: LogStep): Emission => [this.adopted.has(s.id) ? { ...s } : s];
    switch (it.type) {
      case "CommandExecution": {
        const cmd = commandText(it.command);
        // codex classifies what it ran (`parsed_cmd`): one read of a file / one search is a read / a search, the rest a command.
        const parsed = Array.isArray(it.parsed_cmd) && it.parsed_cmd.length === 1 ? it.parsed_cmd[0] as Record<string, unknown> : undefined;
        const kind = parsed?.type === "read" && typeof (parsed.path ?? parsed.name) === "string" ? "read"
          : parsed?.type === "search" ? "search" : parsed?.type === "list_files" ? "read" : "run";
        const subject = kind === "read" ? subjectOf(parsed?.path ?? parsed?.name ?? parsed?.cmd) : kind === "search" ? subjectOf(parsed?.query ?? parsed?.cmd) : subjectOf(cmd);
        const s = put({ ...base, tool: "command", cat: kind, subject: subject ?? subjectOf(cmd), ...(typeof it.exit_code === "number" ? { exitCode: it.exit_code } : {}) });
        const text = String(it.aggregated_output ?? it.formatted_output ?? "");
        if (text) bodyOf(s, text, RESULT_MAX);
        inputOf(s, cmd);
        return out(s);
      }
      case "McpToolCall": {
        const tool = `${it.server}:${it.tool}`;
        const anchor = isReplyTool(tool) ? replyAnchor(it.arguments) : undefined;
        if (isReplyTool(tool)) this.spoke = true;
        const s = put({ ...base, tool, cat: /^agend/.test(String(it.server)) ? "message" : "mcp", subject: subjectOf(tool), ...(anchor ? { anchor } : {}) });
        inputOf(s, it.arguments);
        const text = resultText((it.result as Record<string, unknown> | undefined)?.content);
        if (text) { bodyOf(s, text, RESULT_MAX); replyResult(s, text); }
        return out(s);
      }
      case "FileChange": {
        const files = Object.keys((it.changes as Record<string, unknown>) ?? {});
        const s = put({ ...base, tool: "file_change", cat: "edit", subject: subjectOf(files.join(", ")) });
        const text = [it.stdout, it.stderr].filter((x) => typeof x === "string" && x).join("\n");
        if (text) bodyOf(s, text, RESULT_MAX);
        return out(s);
      }
      case "Extension": {
        // web search / page open (`kind: "web.search"`): what was asked or opened; the results are not kept.
        if (it.kind !== "web.search") return [];
        const action = it.action as Record<string, unknown> | undefined;
        const queries = Array.isArray(action?.queries) ? (action!.queries as unknown[]).map(String).join(" · ") : "";
        const s = put({ ...base, tool: "web.search", cat: "web", subject: subjectOf(action?.url ?? it.query ?? (queries || undefined)) });
        return out(s);
      }
      case "ImageView": {
        const s = put({ ...base, tool: "view_image", cat: "read", subject: subjectOf(filePath(it.path)) });
        return out(s);
      }
    }
    return [];
  }

  /** A long rollout line: an output completes its call with the start of its text; a call starts by its name. */
  protected override long(head: string, bytes: number): Emission {
    // `compacted` carries the whole replacement history (megabytes): it is a long line, and its type is all that is read of it.
    if (/^\{[^{}]{0,200}"type":"compacted"/.test(head)) return this.compacted(tsOf(/"timestamp":"([^"]{10,40})"/.exec(head)?.[1]));
    if (!head.includes('"type":"response_item"')) return [];
    const type = /"payload":\{[^{}]{0,400}?"type":"(function_call|custom_tool_call|function_call_output|custom_tool_call_output)"/.exec(head)?.[1];
    const id = /"call_id":"([^"]{1,200})"/.exec(head)?.[1];
    if (!type || !id) return [];
    const ts = tsOf(/"timestamp":"([^"]{10,40})"/.exec(head)?.[1]);
    if (type.endsWith("_output")) return this.answered(id, headString(head, "text") ?? headString(head, "output") ?? "", ts, bytes);
    const name = /"name":"([^"]{1,200})"/.exec(head)?.[1] ?? "tool";
    // Its input is not read (too long): the head can still say it sends a reply.
    if (isReplyTool(name) || REPLY_IN_SCRIPT.test(head)) this.spoke = true;
    const s = this.add({ id, kind: "tool", ts, tool: name, ...describeTool(name, undefined), status: "running", bodyBytes: bytes });
    this.called(id, type, name, ts);
    return [s];
  }
}

/** A kiro tool result's text: stdout and stderr of a command (with its exit status), or its text blocks. */
function kiroResultText(content: unknown): { text: string; exit?: number } {
  const blocks = Array.isArray(content) ? content : [];
  const parts: string[] = [];
  let exit: number | undefined;
  for (const b of blocks) {
    const blk = b as Record<string, unknown>;
    // v2: { kind: "json" | "text", data } — classic: { Json: {...} } | { Text: "..." }
    const json = (blk.kind === "json" ? blk.data : blk.Json) as Record<string, unknown> | undefined;
    const text = blk.kind === "text" ? blk.data : blk.Text;
    if (json && typeof json === "object") {
      const m = /(-?\d+)/.exec(String(json.exit_status ?? ""));
      if (m) exit = Number(m[1]);
      for (const k of ["stdout", "stderr"]) if (typeof json[k] === "string" && json[k]) parts.push(json[k] as string);
      if (!parts.length && !("stdout" in json) && !("stderr" in json)) parts.push(JSON.stringify(json));
    } else if (typeof text === "string") parts.push(text);
  }
  return { text: parts.join("\n"), ...(exit !== undefined ? { exit } : {}) };
}
/** kiro's tool input without its own bookkeeping field (`__tool_use_purpose` is shown as the subject when nothing else is). */
function kiroInput(input: unknown): { input: unknown; purpose?: string } {
  if (!input || typeof input !== "object" || Array.isArray(input)) return { input };
  const { __tool_use_purpose: purpose, ...rest } = input as Record<string, unknown>;
  return { input: rest, ...(typeof purpose === "string" && purpose ? { purpose } : {}) };
}

/**
 * kiro TUI (v2): the session's message log `<KIRO_HOME>/sessions/cli/<id>.jsonl` — `Prompt` (a turn: its text),
 * `AssistantMessage` (`text`; `toolUse` running, by `toolUseId`; `thinking` never), `ToolResults` (`toolResult`
 * completes its call: status, stdout/stderr, exit status). Only a Prompt carries a time.
 */
export class KiroV2StepParser extends StepParser {
  private skipped = new Set<string>();
  protected record(e: Record<string, unknown>): Emission {
    const d = e.data as Record<string, unknown> | undefined;
    if (!d) return [];
    const content = Array.isArray(d.content) ? d.content as Array<Record<string, unknown>> : [];
    if (e.kind === "Prompt") {
      const meta = d.meta as Record<string, unknown> | undefined;
      const raw = typeof meta?.timestamp === "number" ? meta.timestamp : 0;
      const ts = raw > 1e12 ? raw : raw * 1000;
      const text = content.filter(b => b.kind === "text" && typeof b.data === "string").map(b => b.data as string).join("\n");
      if (!text.trim()) return [];
      const out = this.newTurn(String(d.message_id ?? (this.at >= 0 ? `o${this.at}` : "")));
      const s = this.add({ kind: "user", ts }); bodyOf(s, text, TEXT_MAX); out.push(s);
      return out;
    }
    const out: LogStep[] = [];
    if (e.kind === "AssistantMessage") {
      for (const b of content) {
        if (b.kind === "text" && typeof b.data === "string" && b.data.trim()) {
          const s = this.add({ kind: "assistant", ts: 0 }); bodyOf(s, b.data, TEXT_MAX); out.push(s);
        } else if (b.kind === "toolUse" && b.data && typeof (b.data as Record<string, unknown>).toolUseId === "string") {
          const u = b.data as Record<string, unknown>;
          const name = String(u.name ?? "tool");
          if (THINKING_TOOLS.has(name)) { this.skipped.add(u.toolUseId as string); continue; }
          const { input, purpose } = kiroInput(u.input);
          const desc = describeTool(name, input);
          const s = this.add({ id: u.toolUseId as string, kind: "tool", ts: 0, tool: name, ...desc, ...(desc.subject ? {} : purpose ? { subject: subjectOf(purpose) } : {}), status: "running" });
          inputOf(s, input);
          out.push(s);
        }
      }
    } else if (e.kind === "ToolResults") {
      for (const b of content) {
        if (b.kind !== "toolResult" || !b.data) continue;
        const r = b.data as Record<string, unknown>;
        const id = String(r.toolUseId ?? "");
        if (this.skipped.has(id)) continue;                                   // a thinking "tool": its result is thinking too
        const s = this.close(id) ?? this.add({ id: id || undefined, kind: "tool", ts: 0, tool: "", cat: "other", status: "done" });
        const { text, exit } = kiroResultText(r.content);
        s.status = r.status === "error" || (exit !== undefined && exit !== 0) ? "failed" : "done";
        if (exit !== undefined) s.exitCode = exit;
        if (text) bodyOf(s, text, RESULT_MAX);
        out.push({ ...s });
      }
    }
    return out;
  }

  /**
   * A tool result too long to parse (a command's whole output): its first call completes with the start of its output
   * and the exit code the head shows. A long reply or prompt is read whole by the Log instead (log-service.ts).
   */
  protected override long(head: string, bytes: number): Emission {
    if (!/^\{"version":"[^"]{1,20}","kind":"ToolResults"/.test(head)) return [];
    const id = /"toolUseId":"([^"]{1,200})"/.exec(head)?.[1];
    if (!id || this.skipped.has(id)) return [];
    const s = this.close(id) ?? this.add({ id, kind: "tool", ts: 0, tool: "", cat: "other", status: "done" });
    // The result's own status comes after its content (past the head): the exit code, near the start, decides. A long
    // result without one is an output, not an error message (those are short).
    const exit = /"exit_status":(?:"[^"\d-]{0,20})?(-?\d+)/.exec(head)?.[1];
    s.status = exit !== undefined && Number(exit) !== 0 ? "failed" : "done";
    if (exit !== undefined) s.exitCode = Number(exit);
    s.bodyBytes = bytes;
    const text = headString(head, "stdout") ?? headString(head, "data");
    if (text) bodyOf(s, text, RESULT_MAX);
    return [{ ...s }];
  }
}

/**
 * kiro classic (v1): one conversation row's `history` — each entry a user side (`Prompt`, `ToolUseResults`,
 * `CancelledToolUses`) and an assistant side (`ToolUse` with its text and calls, or `Response`). The row is rewritten
 * as the conversation goes on, so its steps are the whole history's; ids are by entry (`h<i>.<n>`) and calls by their
 * own id. Read in the kiro worker (never on the fleet loop); `max` bounds what comes back.
 */
export function kiroClassicSteps(value: unknown, max = 2000): { steps: LogStep[]; entries: number } {
  const history = Array.isArray((value as { history?: unknown })?.history) ? (value as { history: unknown[] }).history : [];
  const p = new KiroClassicParser();
  history.forEach((h, i) => p.entry(h, i));
  return { steps: p.steps.slice(-max), entries: history.length };
}
class KiroClassicParser extends StepParser {
  private skipped = new Set<string>();
  protected record(): Emission { return []; }
  entry(h: unknown, i: number): void {
    const e = (h ?? {}) as Record<string, unknown>;
    const user = (e.user ?? {}) as Record<string, unknown>;
    const ts = tsOf(user.timestamp);
    const content = (user.content ?? {}) as Record<string, unknown>;
    (this as unknown as { at: number }).at = i;
    const prompt = (content.Prompt as Record<string, unknown> | undefined)?.prompt;
    const results = ((content.ToolUseResults ?? content.CancelledToolUses) as Record<string, unknown> | undefined)?.tool_use_results;
    const cancelled = !!content.CancelledToolUses;
    if (typeof prompt === "string" && prompt.trim()) {
      this.newTurn(`h${i}`);
      const s = this.add({ id: `h${i}.u`, kind: "user", ts }); bodyOf(s, prompt, TEXT_MAX);
    }
    for (const r of Array.isArray(results) ? results as Array<Record<string, unknown>> : []) {
      const id = String(r.tool_use_id ?? "");
      if (this.skipped.has(id)) continue;
      const s = this.close(id) ?? this.add({ id: id || `h${i}.r`, kind: "tool", ts, tool: "", cat: "other", status: "done" });
      const { text, exit } = kiroResultText(r.content);
      s.status = cancelled ? "interrupted" : r.status === "Error" || r.status === "error" || (exit !== undefined && exit !== 0) ? "failed" : "done";
      if (exit !== undefined) s.exitCode = exit;
      if (text) bodyOf(s, text, RESULT_MAX);
    }
    // A cancel's prompt starts the next turn only after its results close the calls it cancelled (a new turn would
    // interrupt them first, and their results would find no call).
    if (cancelled) {
      const cp = (content.CancelledToolUses as Record<string, unknown>).prompt;
      if (typeof cp === "string" && cp.trim()) { this.newTurn(`h${i}`); const s = this.add({ id: `h${i}.u`, kind: "user", ts }); bodyOf(s, cp, TEXT_MAX); }
    }
    const a = (e.assistant ?? {}) as Record<string, unknown>;
    const tu = a.ToolUse as Record<string, unknown> | undefined, resp = a.Response as Record<string, unknown> | undefined;
    const text = (tu ?? resp)?.content;
    if (typeof text === "string" && text.trim()) { const s = this.add({ id: `h${i}.a`, kind: "assistant", ts }); bodyOf(s, text, TEXT_MAX); }
    for (const u of Array.isArray(tu?.tool_uses) ? tu!.tool_uses as Array<Record<string, unknown>> : []) {
      const name = String(u.orig_name ?? u.name ?? "tool");
      if (THINKING_TOOLS.has(name)) { this.skipped.add(String(u.id ?? "")); continue; }
      const { input, purpose } = kiroInput(u.orig_args ?? u.args);
      const desc = describeTool(name, input);
      const s = this.add({ id: String(u.id ?? `h${i}.t`), kind: "tool", ts, tool: name, ...desc, ...(desc.subject ? {} : purpose ? { subject: subjectOf(purpose) } : {}), status: "running" });
      inputOf(s, input);
    }
  }
}

/* ------------------------------------------------------------------ backfill: the end of a transcript */

export const BACKFILL_MAX_BYTES = 8 * 1024 * 1024;
const BACKFILL_CHUNK = 256 * 1024;

/**
 * The last records of a JSONL transcript, in file order, each with its byte offset — complete lines, and long lines (over LINE_MAX_BYTES) by
 * their head and size — read backwards in BACKFILL_CHUNK chunks, at most `maxBytes`, stopping once `maxLines` records
 * are held. A record still being written (after the last line end) is not included. `truncated`: older records exist
 * that were not read. Async and bounded — for an on-demand backfill when a Log is opened, never a whole-file read.
 * `end` (a record start from an earlier read) reads the records before it instead: the older page.
 *
 * Of the record that crosses a chunk's left edge only its first LINE_MAX_BYTES + LONG_HEAD_BYTES are kept (with its
 * exact length): enough for a short record whole, or for a long one's head.
 */
/** A record and where it starts in the file (its byte offset). */
export interface TailRecord { record: string | LongLine; at: number }

export async function readTailRecords(path: string, opts: { maxBytes?: number; maxLines?: number; end?: number } = {}): Promise<{ records: TailRecord[]; truncated: boolean; end: number; skip?: true }> {
  const maxBytes = Math.max(1, opts.maxBytes ?? BACKFILL_MAX_BYTES);
  const maxLines = Math.max(1, opts.maxLines ?? 2000);
  const out: TailRecord[] = [];
  const KEEP = LINE_MAX_BYTES + LONG_HEAD_BYTES;
  const fh = await openTranscript(path);
  try {
    // The last complete record ends at a line boundary. Finding it is part of the read, so it is inside the budget too: an
    // unfinished record after it (a record being written, or one of megabytes) is never scanned past `maxBytes`.
    // `end` (a record start from an earlier read: a boundary) is where the look begins — the older records before it — and
    // nothing after it is read; with none, the file's end.
    const size = (await fh.stat()).size;
    const from = opts.end !== undefined ? Math.min(opts.end, size) : size;
    const found = await boundaryBefore(fh, path, from, maxBytes);
    // No line end within the budget: an unfinished record longer than it. Complete lines only — none is returned. The cursor of a
    // read from the file's end is inside that record (`skip`: the next forward read drops through its end), not a boundary.
    if (found.at === null) return { records: out, truncated: true, end: from, ...(opts.end === undefined ? { skip: true as const } : {}) };
    const end = found.at;
    if (end === 0) return { records: out, truncated: false, end };
    let pos = end - 1;                 // the last record's line end (excluded); records lie between line ends
    let recEnd = end - 1;              // where the record being assembled ends (its line end)
    let acc: Buffer = Buffer.alloc(0); // its bytes after the current chunk: its first KEEP bytes at most
    let read = found.read;             // the boundary search's reads count against the budget
    const emit = (bytes: Buffer, total: number, at: number) => { if (total > 0) out.push({ record: toRecord(bytes, total, at), at }); };
    while (pos > 0 && read < maxBytes && out.length < maxLines) {
      const length = Math.min(BACKFILL_CHUNK, pos, maxBytes - read);
      const start = pos - length;
      const buf = Buffer.alloc(length);
      for (let filled = 0; filled < length;) {
        const { bytesRead } = await fh.read(buf, filled, length - filled, start + filled);
        if (bytesRead <= 0) throw new Error(`readTailRecords: no progress reading ${path} at ${start + filled}`);
        filled += bytesRead;
      }
      read += length;
      let segEnd = length;
      for (let i = length - 1; i >= 0 && out.length < maxLines; i--) {
        if (buf[i] !== 0x0a) continue;
        const total = recEnd - (start + i + 1);
        emit(Buffer.concat([buf.subarray(i + 1, segEnd), acc]), total, start + i + 1);
        acc = Buffer.alloc(0);
        recEnd = start + i;
        segEnd = i;
      }
      if (out.length >= maxLines) { pos = start + segEnd; break; }
      acc = Buffer.concat([buf.subarray(0, segEnd), acc]);
      if (acc.length > KEEP) acc = acc.subarray(0, KEEP);
      pos = start;
    }
    // The first record of the file, when the read reached it.
    if (pos === 0 && out.length < maxLines) { emit(acc, recEnd, 0); recEnd = 0; }
    return { records: out.reverse(), truncated: recEnd > 0, end };
  } finally {
    await fh.close();
  }
}

/** Metadata-only startup look. No forward cursor is exposed when a boundary does not fit the read budget. */
export async function readStartupTailRecords(path: string, opts: { end: number; maxBytes?: number; maxLines?: number }): Promise<{ records: TailRecord[]; truncated: boolean }> {
  const maxBytes = Math.max(1, opts.maxBytes ?? BACKFILL_MAX_BYTES);
  const maxLines = Math.max(1, opts.maxLines ?? 2000);
  const fh = await open(path, "r");
  try {
    // The cursor is applied before any boundary read; all physical reads share the same budget.
    const size = (await fh.stat()).size;
    let boundary = Math.max(0, Math.min(opts.end, size)), end = 0, read = 0;
    while (boundary > 0 && read < maxBytes) {
      // The usual cursor already ends just after LF; one byte verifies it without rereading its whole chunk.
      const length = Math.min(read === 0 ? 1 : BACKFILL_CHUNK, boundary, maxBytes - read);
      const start = boundary - length, buf = Buffer.alloc(length);
      for (let filled = 0; filled < length;) {
        const { bytesRead } = await fh.read(buf, filled, length - filled, start + filled);
        if (bytesRead <= 0) throw new Error(`readStartupTailRecords: no progress reading ${path} at ${start + filled}`);
        filled += bytesRead; read += bytesRead;
      }
      const lf = buf.lastIndexOf(0x0a);
      if (lf >= 0) { end = start + lf + 1; break; }
      boundary = start;
    }
    if (end === 0) return { records: [], truncated: boundary > 0 };
    const { records, truncated } = await readTailAtBoundary(path, fh, end, maxBytes - read, maxLines);
    return { records, truncated };
  } finally { await fh.close(); }
}

async function readTailAtBoundary(path: string, fh: FileHandle, end: number, maxBytes: number, maxLines: number) {
  const out: TailRecord[] = [];
  const KEEP = LINE_MAX_BYTES + LONG_HEAD_BYTES;
  let read = 0;
  let pos = end - 1;                 // the last record's line end (excluded); records lie between line ends
  let recEnd = end - 1;              // where the record being assembled ends (its line end)
  let acc: Buffer = Buffer.alloc(0); // its bytes after the current chunk: its first KEEP bytes at most
  const emit = (bytes: Buffer, total: number, at: number) => { if (total > 0) out.push({ record: toRecord(bytes, total, at), at }); };
  while (pos > 0 && read < maxBytes && out.length < maxLines) {
    const length = Math.min(BACKFILL_CHUNK, pos, maxBytes - read);
    const start = pos - length;
    const buf = Buffer.alloc(length);
    for (let filled = 0; filled < length;) {
      const { bytesRead } = await fh.read(buf, filled, length - filled, start + filled);
      if (bytesRead <= 0) throw new Error(`readTailRecords: no progress reading ${path} at ${start + filled}`);
      filled += bytesRead;
    }
    read += length;
    let segEnd = length;
    for (let i = length - 1; i >= 0 && out.length < maxLines; i--) {
      if (buf[i] !== 0x0a) continue;
      const total = recEnd - (start + i + 1);
      emit(Buffer.concat([buf.subarray(i + 1, segEnd), acc]), total, start + i + 1);
      acc = Buffer.alloc(0);
      recEnd = start + i;
      segEnd = i;
    }
    if (out.length >= maxLines) { pos = start + segEnd; break; }
    acc = Buffer.concat([buf.subarray(0, segEnd), acc]);
    if (acc.length > KEEP) acc = acc.subarray(0, KEEP);
    pos = start;
  }
  // The first record of the file, when the read reached it.
  if (pos === 0 && out.length < maxLines) { emit(acc, recEnd, 0); recEnd = 0; }
  return { records: out.reverse(), truncated: recEnd > 0, end };
}

function toRecord(piece: Buffer, bytes: number, offset: number): string | LongLine {
  if (bytes > LINE_MAX_BYTES) {
    let endAt = Math.min(LONG_HEAD_BYTES, piece.length);
    if (endAt < piece.length) while (endAt > 0 && (piece[endAt]! & 0xc0) === 0x80) endAt--;
    return { at: 0, head: piece.toString("utf-8", 0, endAt), bytes, complete: true, offset };
  }
  return piece.toString("utf-8");
}

/** Parse `records` (file order) with `parser` and return its last `max` steps. */
export function stepsOf(parser: { push(item: string | LongLine, at?: number): Emission; steps: LogStep[] }, records: readonly TailRecord[], max = 200): LogStep[] {
  for (const r of records) parser.push(r.record, r.at);
  return parser.steps.slice(-max);
}

/* ------------------------------------------------------------------ the chat's view of a step (AGEND-197) */

/**
 * AGEND-197: what the chat's activity block may show of a step, by the agent's own `tool_progress` — decided HERE, on the
 * server, so a level below `verbose` never sends what only `verbose` shows (the page cannot "hide" what it was never given):
 *
 * - `standard`: the summary. A tool call keeps its kind, tool, status and time; its subject only where it is the thing
 *   itself worth naming — a path (read / edit), `server:tool` (mcp), the program of a shell command (never its arguments).
 *   A search's pattern, a web address, a sub-agent's task, a plan, the arguments (`input`) and the result (`body`) are dropped.
 * - `verbose`: the same step as the Log shows it (masked and cut as ever): the command, the arguments, the output.
 *
 * Every level: a person's prompt text is dropped (the chat already shows it; the step only anchors the turn).
 */
export function chatStep(step: LogStep, level: Exclude<ToolProgressLevel, "off">): LogStep {
  if (step.kind === "user") { const { body: _body, bodyCut: _cut, ...rest } = step; void _body; void _cut; return rest; }
  if (step.kind !== "tool" || level === "verbose") return step;
  const { input: _input, inputCut: _inputCut, body: _body, bodyCut: _bodyCut, bodyBytes: _bytes, subject, ...rest } = step;
  void _input; void _inputCut; void _body; void _bodyCut; void _bytes;
  let keep: string | undefined;
  switch (step.cat) {
    case "read": case "edit": case "mcp": keep = subject; break;
    case "run": { const prog = subject && step.tool !== "exec" ? shellProgramName(subject).replace(/^.*[\\/]/, "") : ""; keep = prog || undefined; break; }
    default: keep = undefined;                       // search, web, agent, plan, message, other: the label alone
  }
  return { ...rest, ...(keep ? { subject: keep } : {}) };
}

/** The masking and bounding every step's strings go through, for a producer that is not a transcript parser (#3731). */
export { subjectOf as stepSubject, inputOf as stepInput, bodyOf as stepBody };
