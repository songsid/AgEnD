/**
 * The MySQL / MariaDB clients' password glued to `-p` (`mysql -u root -pS3cret shop`): no name and no `=`, so no rule in
 * log-steps.ts sees it. Only after a client's name, and only a lowercase `-p` with a value: `-P3306` is the port, a bare
 * `-p` asks for the password. When in doubt the text is masked, never shown.
 *
 * M-5341: a command is often inside something else that escapes it (a JSON string, `ssh db "…"`, `sh -c '…'`). Such a
 * layer is a Layer below, and `unit` reads the text through all the open ones, so a value ends where the shell that runs
 * it would end it. One pass over the text: a character is read a bounded number of times, so there is no length limit.
 *
 * It is never weaker than the plain reading of #5731 (`plainRanges`): see `plainToo`.
 */
const CLIENTS = "mysql(?:dump|admin|import|show|check|pump|slap|binlog|sh|repair|analyze|optimize|hotcopy|access|_upgrade|_secure_installation)?|mariadb(?:-[a-z][a-z-]*)?";
/** A client's name in a word, in any case, after a path, a quote or `\n` as JSON writes a new line, with or without .exe. */
const CLIENT = new RegExp(`(?:(?<![A-Za-z0-9_])|(?<=\\\\[nrt]))(?:${CLIENTS})(?![A-Za-z0-9_])`, "i");
/** The longest tail of a word that is searched for a client's name: a word can be a whole file. */
const WORD_TAIL = 400;
/** Layers inside each other that are read; deeper ones are text. */
const MAX_LAYERS = 5;

/** As a shell splits words: any other white space is part of the word. */
const SPACE = /^[ \t\r\n]/, SEPARATOR = /^[;|&]/, NEWLINE = /^[\r\n]/;
/** A new line as JSON writes it (`\n`, `\r`), which `unit` returns as this. */
const ESCAPED_NEWLINE = "\\n";
/** A space or a line's end after a backslash in double-quoted text: between words it is a space, in a value it is part of it. */
const ESCAPED_SPACE = "\\ ";
/** What may follow a quote that closes a layer, up to the word's end: `"mysql -p"}, …`. Anything else goes on with the word: `'mysql -p'"$PW"`. */
const CLOSER = /^[,)\]}]/, AFTER_CLOSER = /^[.:!?]/;
/** Before a quote that opens a piece of data (JSON, a list of arguments), not a shell's word: after `",` the next one may follow at once. */
const BEFORE_DATA = /^[:,[{(=]/;
/** A quote opens a layer at the start of a word or after one of these; an apostrophe (don't) opens nothing. */
const BEFORE_OPEN = /^[=([{:"'`$]/;

/* `-p…` that is another command's own option, although a client's name is a word before it. Each needs both the command and the shape. */
const FIND_TEST = /^(?:rint|rint0|rintf|rune|ath|erm)$/;
const PORTS = /^(?:[\d.]+:|\[[\da-f:]+\]:)?\d{1,5}(?:-\d{1,5})?:\d{1,5}(?:-\d{1,5})?(?:\/(?:tcp|udp|sctp))?$/i;
const CONTAINER = /^(?:docker|podman|nerdctl)$/;
const FIND_RUNS = /^-(?:exec|execdir|ok|okdir)$/;
/** Options of `docker run` with a value of their own, which can have a client's name; any other word with one is the image. */
const CONTAINER_VALUE = /^(?:-[evhlwu]|--(?:name|hostname|network|net|network-alias|volume|volumes-from|env|env-file|label|link|mount|workdir|user|restart))$/;
const FILE_TOOL = /^(?:cp|ls|mkdir|tar|rsync|install)$/, COMPILER = /^(?:gcc|g\+\+|cc|c\+\+|clang|clang\+\+)$/;

/**
 * The words of the command being read that decide whether a `-p…` is its own: its first word, and whether it runs another
 * command from here on (`run`), whose options are not its own. `client`: a client's name came before, here or in a command
 * this one is in; `seen`: here.
 */
interface Command { client: boolean; seen: boolean; first: string; container: boolean; run: boolean; before: string }
const newCommand = (client = false): Command => ({ client, seen: false, first: "", container: false, run: false, before: "" });
function read(cmd: Command, word: string): void {
  if (!word) return;
  const client = CLIENT.test(word.slice(-WORD_TAIL)), { before } = cmd;
  if (client) cmd.client = cmd.seen = true;
  cmd.before = "";
  if (word.length > 200) { cmd.first ||= "?"; return; }
  const name = word.replace(/^.*[/\\"'`(]/, "");
  if (!cmd.first && !/^\w+=/.test(word) && name !== "sudo" && name !== "env") cmd.first = name;
  else if (CONTAINER.test(cmd.first) && (name === "run" || name === "create")) cmd.container = true;
  // The image of a container (or its --entrypoint) comes before the options of the command run in it; so does find's -exec.
  else if (cmd.container ? client && (word.startsWith("--entrypoint=") || (!word.startsWith("-") && !CONTAINER_VALUE.test(before))) : cmd.first === "find" && FIND_RUNS.test(word)) cmd.run = true;
  cmd.before = word;
}
function ownOption(cmd: Command, value: string): boolean {
  if (cmd.run || value.length > 60) return false;
  return (cmd.first === "find" && FIND_TEST.test(value)) || (COMPILER.test(cmd.first) && value === "thread") || (cmd.container && PORTS.test(value))
    || (FILE_TOOL.test(cmd.first) && /^[A-Za-z]{1,3}$/.test(value));
}

/**
 * Quoted text a command can be in. `end`: where its closing quote is (or, for text that is escaped but whose opening
 * quote is not in it, where that ends). `cmd`: the command it is an argument of, which goes on after it; the text in it is
 * read as a command of its own. `data`: opened where data has a quote (BEFORE_DATA). `none`: up to
 * where a quote that doesn't close was looked for, so it is looked for once. `subs`: the `$(…)` that are open in it.
 */
interface Layer { quote: string; start: number; end: number; data: boolean; cmd: Command; none: Record<string, number>; subs: Sub[] }
/**
 * An open `$(…)`, `<(…)`, or backtick inside a word. `before`: a client's name came before it, so what follows a separator in it,
 * and what follows it, may still be the client's: `mysql -h $(date; ls x) -p…`. `within`: one came in it: `$(which mysql | head -1) -p…`.
 * `moved`: the quote it began in closed first (`"$(grep "a|b" f)"`). `cases`: it is in a `case … esac`, whose patterns end with `)` too.
 */
interface Sub { mark: "(" | "`"; before: boolean; within: boolean; moved: boolean; cases: boolean }

type Range = [from: number, to: number];

class Scanner {
  private readonly n: number;
  private readonly layers: Layer[];
  private cmd = newCommand();
  /** What to mask, in order. */
  readonly ranges: Range[] = [];
  /** Where a client's `-p` has no value, or `-p…` is another command's own option. */
  readonly own = new Set<number>();
  /**
   * Where the first `(` or backtick is. After it no `-p…` counts as another command's own option: a command in `$(…)` can have
   * quotes and commands of its own in it, so which command a later word belongs to is not certain: `mysql -h $(ls x) -p…`.
   */
  private readonly nested: number;
  /** The next place of a mark, found once. */
  private readonly found = new Map<string, number>();
  /** What `unit` read: one character as the innermost layer means it ("" for one with no meaning), and its length in the text. */
  private ch = "";
  private len = 0;

  /** Did a client's command go on after a separator in an open `$(…)`, or after its end? Without `follow` it never does. */
  followed = false;

  constructor(private readonly text: string, private readonly follow = true) {
    this.n = text.length;
    const nested = text.search(/[(`]/); this.nested = nested < 0 ? this.n : nested;
    this.layers = [{ quote: "", start: 0, end: this.n, data: false, cmd: this.cmd, none: {}, subs: [] }];
  }
  private get depth(): number { return this.layers.length - 1; }
  private get top(): Layer { return this.layers[this.layers.length - 1]!; }

  /** Reads the character at `j` through the layers up to `depth`. */
  private unit(j: number, depth: number): string {
    if (j >= this.n) { this.len = 1; return this.ch = ""; }
    if (depth === 0) { this.len = 1; return this.ch = this.text[j]!; }
    const { quote } = this.layers[depth]!;
    this.unit(j, depth - 1);
    if (quote === '"' && this.ch === "\\") {
      const first = this.len, c = this.unit(j + first, depth - 1);
      this.len += first;
      // \\ \" \$ \` are the character itself; the rest (\', \u0041) has no meaning for the command.
      this.ch = c === "\\" || c === '"' || c === "$" || c === "`" ? c : c === "n" || c === "r" ? ESCAPED_NEWLINE : SPACE.test(c) ? ESCAPED_SPACE : "";
    } else if (quote === "'" && this.ch === "'") this.single(j, depth - 1);
    return this.ch;
  }
  /** At a `'` in single-quoted text: is it one the text holds ('\'' or '"'"')? Then all of it is read as one `'`. */
  private single(j: number, depth: number): boolean {
    const own = this.len;
    for (const rest of ["\\''", `"'"'`]) {
      let at = j + own, k = 0;
      while (k < rest.length && this.unit(at, depth) === rest[k]) { at += this.len; k++; }
      if (k === rest.length) { this.ch = "'"; this.len = at - j; return true; }
    }
    this.ch = "'"; this.len = own; return false;
  }
  private next(mark: string, from: number): number {
    const had = this.found.get(mark);
    if (had !== undefined && had >= from) return had;
    const at = this.text.indexOf(mark, from), place = at < 0 ? Infinity : at;
    this.found.set(mark, place);
    return place;
  }
  private onThisLine(mark: string, from: number): boolean { const at = this.next(mark, from); return at < Infinity && at < this.next("\n", from); }

  /** Where the quote opened before `from` closes within the innermost layer, or -1. */
  private closing(quote: string, from: number): number {
    const layer = this.top, depth = this.depth;
    if ((layer.none[quote] ?? -1) >= from) return -1;
    let j = from;
    for (; j < layer.end; j += this.len) {
      const c = this.unit(j, depth);
      if (quote === "`" && NEWLINE.test(c)) break;
      if (quote === '"' && c === "\\") { const own = this.len; this.unit(j + own, depth); this.len += own; continue; }
      if (c === quote && !(quote === "'" && this.single(j, depth))) return j;
    }
    layer.none[quote] = j;
    return -1;
  }
  /** Opens the layer whose opening quote, `length` long, is at `j`. */
  private open(quote: string, j: number, length: number): boolean {
    if (this.depth >= MAX_LAYERS) return false;
    const end = this.closing(quote, j + length);
    if (end < 0) return false;
    let k = j - 1;
    while (k >= 0 && SPACE.test(this.text[k]!)) k--;
    this.push(quote, j + length, end, k >= 0 && BEFORE_DATA.test(this.text[k]!));
    return true;
  }
  private push(quote: string, start: number, end: number, data: boolean): void {
    this.layers.push({ quote, start, end, data, cmd: this.cmd, none: {}, subs: [] });
    this.cmd = newCommand(this.cmd.client);
  }
  /** At `\"` outside any layer: the text is a piece of a JSON string. It is read as one up to its closing quote, or its line's end. */
  private openPiece(j: number): boolean {
    if (this.depth || !this.onThisLine('\\"', j + 2)) return false;
    const line = Math.min(this.next("\n", j), this.n), quote = this.closing('"', j);
    this.push('"', j, quote < 0 ? line : Math.min(quote, line), false);
    return true;
  }
  /**
   * Back to the command the innermost layer is an argument of. It keeps no option of its own if the layer ran a client
   * (`"mysql"` alone is only its name).
   */
  private close(): void {
    const { cmd, start, end, subs } = this.layers.pop()!, { client, seen, first } = this.cmd, body = this.text.slice(start, end);
    this.cmd = { ...cmd, client: cmd.client || client, seen: cmd.seen || seen, first: cmd.first || first, run: cmd.run || (seen && /\s/.test(body)) };
    for (const s of subs) this.top.subs.push({ ...s, moved: true });
  }
  /** The next command, after a separator or at a new line. In an open `$(…)` it may still be in a client's argument. */
  private nextCommand(): void {
    const sub = this.top.subs[this.top.subs.length - 1];
    if (sub) sub.within ||= this.cmd.client;
    if (sub?.before) this.followed = true;
    this.cmd = newCommand(sub?.before);
  }
  /** In a `$(…)` whose own quotes closed first: is it uncertain which quotes the text is in? */
  private unsure(): boolean { return this.layers.some(({ subs }) => subs[subs.length - 1]?.moved); }
  /** An unquoted character of a word, the one before it, and the word up to it: does it open or close a `$(…)`? */
  private substitution(c: string, before: string, word: string): void {
    if (!this.follow || (c !== "(" && c !== ")" && c !== "`")) return;
    const { subs } = this.top, open = subs[subs.length - 1];
    if (c === "(" ? open || /^[$<>]$/.test(before) : c === "`" && open?.mark !== "`") { subs.push({ mark: c as Sub["mark"], before: this.cmd.client, within: false, moved: false, cases: false }); return; }
    if (c === "(") return;
    // A `)` in the quotes after a `$(` whose own quotes closed first ends that one.
    const outer = this.layers[this.depth - 1]?.subs, from = open ? subs : outer?.[outer.length - 1]?.moved ? outer : null;
    if (!from || (c === ")" && from[from.length - 1]!.mark === "`")) return;
    const sub = from[from.length - 1]!, { first } = this.cmd;
    if (c === ")" && first === "case") sub.cases = true;
    if (sub.cases && word !== "esac" && first !== "esac") return;
    const { before: had, within } = from.pop()!;
    if (had || within) { this.followed ||= !this.cmd.client; this.cmd.client = true; }
  }
  /** The place after a layer's closing quote. */
  private after(layer = this.depth): number { const { end } = this.layers[layer]!; if (NEWLINE.test(this.text[end] ?? "\n")) return end; this.unit(end, layer - 1); return end + this.len; }
  /** Does a layer's closing quote also end the word? */
  private endsWord(layer = this.depth): boolean {
    const depth = layer - 1, { end } = this.layers[depth]!;
    let k = this.after(layer), closed = false;
    for (; k < end; k += this.len) {
      const c = this.unit(k, depth);
      if (SPACE.test(c) || SEPARATOR.test(c) || c === ESCAPED_NEWLINE) return true;
      if (CLOSER.test(c)) closed = true;
      else if (!closed || !AFTER_CLOSER.test(c)) return closed && this.layers[layer]!.data && /^["'`]/.test(c);
    }
    return !depth || this.endsWord(depth);   // both close here: does the outer one end it?
  }

  /**
   * The end of a -p value that goes on at `j`: the next space or separator outside quotes, escapes and $(…), or the end
   * of the layer it is in. A quote that never closes runs to the end of its line.
   */
  private valueEnd(j: number): number {
    const modes: string[] = [];
    while (j < this.n) {
      const mode = modes[modes.length - 1];
      if (this.depth && j >= this.top.end) {
        if (NEWLINE.test(this.text[j]!) || (!mode && this.endsWord())) return j;
        this.close(); continue;   // the word goes on after the quote: -p'"$PW"'
      }
      const c = this.unit(j, this.depth);
      if (NEWLINE.test(c)) return j;
      if (mode === "'") { if (c === "'") modes.pop(); j += this.len; continue; }
      if (c === "\\") {
        if (!mode && this.text[j + 1] === '"' && this.openPiece(j)) continue;
        j += this.len; const skipped = this.unit(j, this.depth); j += this.len;
        if (skipped === "\r" && this.text[j] === "\n") j++;
        continue;
      }
      if (mode === "$'" || mode === "`") { if (c === mode[mode.length - 1]) modes.pop(); j += this.len; continue; }
      const own = this.len;
      if (mode === '"' && c === '"') { modes.pop(); j += own; continue; }
      if (mode === "(" && c === ")") { modes.pop(); j += own; continue; }
      if (mode === "(" && c === "(") modes.push("(");
      if (!mode && (SPACE.test(c) || SEPARATOR.test(c))) return j;
      if (mode !== '"' && (c === "'" || c === '"')) modes.push(c);
      else if (c === "`" && (mode || this.onThisLine("`", j + 1))) modes.push("`");
      else if (c === "$") {
        const following = this.unit(j + own, this.depth);
        if (following === "(" || (following === "'" && mode !== '"')) { modes.push(following === "(" ? "(" : "$'"); j += own + this.len; continue; }
      }
      j += own;
    }
    return this.n;
  }
  /** Is there `-p` and a value at `i`? Returns where the value starts, or -1. */
  private valueStart(i: number): number {
    const { end } = this.top;
    if (i >= end || this.unit(i, this.depth) !== "-") return -1;
    const p = i + this.len;
    if (p >= end || this.unit(p, this.depth) !== "p") return -1;
    return p + this.len;
  }

  scan(): this {
    const { text, n } = this;
    let i = 0, last = "";   // last: the character before, for a line that goes on in the next
    const cut = (from: number, to: number) => { this.ranges.push([from, to]); };
    while (i < n) {
      if (this.depth && i >= this.top.end) { i = Math.max(i, this.after()); this.close(); last = ""; continue; }
      const c = this.unit(i, this.depth), length = this.len;
      if (NEWLINE.test(c) || c === ESCAPED_NEWLINE) {
        if (c === "\r" && text[i + 1] === "\n") { i += length; continue; }
        if (!/^[\\`^]$/.test(last)) this.nextCommand();
        last = ""; i += length; continue;
      }
      if (SPACE.test(c) || c === "," || c === ESCAPED_SPACE) { last = c; i += length; continue; }
      if (SEPARATOR.test(c)) { this.nextCommand(); last = c; i += length; continue; }
      if (this.cmd.client) {
        const start = this.valueStart(i), layer = this.top;
        if (start >= 0 && this.depth && i === layer.start && layer.cmd.client && layer.quote !== "`") {   // "-p…": the whole argument is quoted
          const ends = this.endsWord();
          if (start < layer.end || !ends) { let end = layer.end; if (!ends) { end = this.after(); this.close(); end = this.valueEnd(end); } cut(i, end); i = end; continue; }
        } else if (start >= 0 && start <= layer.end && !SPACE.test(this.unit(start, this.depth)) && !SEPARATOR.test(this.ch)) {
          const cmd = this.cmd, end = this.valueEnd(start), value = text.slice(start, end);
          if (!value || (i < this.nested && ownOption(cmd, value))) this.own.add(i); else if (!/^[).,]+$/.test(value)) cut(i, end);
          // The end of a `$(…)` right after the value: `$(mysql -p…)`.
          for (let k = Math.min(/\)*$/.exec(value)![0].length, value.split(")").length - value.split("(").length); k > 0; k--) this.substitution(")", "", "");
          i = Math.max(end, start); last = ""; continue;
        }
        if ((c === '"' || c === "'") && this.closing(c, i + length) < 0) {   // the same, and the quote never closes
          const inner = this.valueStart(i + length);
          if (inner >= 0 && inner < layer.end && !SPACE.test(this.unit(inner, this.depth))) { const end = Math.min(this.next("\n", i), layer.end); cut(i + length, end); i = end; continue; }
        }
      }
      // One word, up to a space, a separator, a quote that opens a layer, or the end of this one.
      let j = i, before = "", opened = false;
      while (j < this.top.end) {
        const w = this.unit(j, this.depth), own = this.len;
        if (SPACE.test(w) || SEPARATOR.test(w) || w === "," || w === ESCAPED_NEWLINE || w === ESCAPED_SPACE) break;
        if (w === '"' || w === "'" || w === "`") {
          if (j === i || BEFORE_OPEN.test(before)) { const word = text.slice(i, j); if (this.open(w, j, own)) { read(this.top.cmd, word); i = j + own; opened = true; break; } }
        } else if (w === "\\") {
          const escaped = this.unit(j + own, this.depth);
          if (escaped === '"' && !this.depth && (j === i || BEFORE_OPEN.test(before)) && this.openPiece(j)) { read(this.top.cmd, text.slice(i, j)); i = j; opened = true; break; }
          if (escaped === '"' || escaped === "'" || escaped === "`" || escaped === "\\") {
            // `\\` before a new line goes on too where the text may be in quotes of a `$(…)`: `"$(ssh db "mysql \\…`.
            const unsure = (escaped === "\\" || escaped === "`") && this.unsure();
            last = unsure && escaped === "\\" ? escaped : "";
            if (unsure) { this.substitution(escaped, "", ""); this.followed = true; }
            before = escaped; j += own + this.len; continue;
          }
        }
        this.substitution(w, before, text.slice(i, j));
        before = last = w; j += own;
      }
      if (opened) { last = ""; continue; }
      const word = text.slice(i, j), { subs } = this.top;
      if (subs.length && /[(`]case$/.test(word.slice(-5))) subs[subs.length - 1]!.cases = true;
      read(this.cmd, word);
      i = Math.max(j, i + 1);
    }
    return this;
  }
}

export function maskMysqlPasswords(text: string): string {
  if (!CLIENT.test(text)) return text;
  const scanner = new Scanner(text).scan(), more = plainToo(text, scanner);
  // Where a client's command went on after a separator in `$(…)`, what is masked without that stays masked too: in a text
  // whose quotes don't add up, one more value found can move where the next ones are.
  if (scanner.followed) more.push(...new Scanner(text, false).scan().ranges);
  const all = more.length ? [...scanner.ranges, ...more].sort((a, b) => a[0] - b[0]) : scanner.ranges;
  let out = "", shown = 0;
  for (const [from, to] of all) {
    if (from >= shown) out += text.slice(shown, from) + "-p[REDACTED]";
    shown = Math.max(shown, to);
  }
  return shown ? out + text.slice(shown) : text;
}

/**
 * What only the plain reading masks, and stays masked. It takes too much where a value ends at the quote around the command
 * (`"mysql -pS3cret", "description": "…"`). That rest is shown only when both read the same `-p`, and all that the plain
 * reading masks has no other `-p` value.
 *
 * Shown on purpose, though the plain reading masks it: another command's own option (`ownOption`), and in data the string
 * after a closed one (`["mysql -pS3cret","next"]`), which a shell would read as one word.
 */
function plainToo(text: string, { ranges, own }: Scanner): Range[] {
  const out: Range[] = [];
  let r = 0;
  for (const m of text.matchAll(/[^\r\n]+/g)) {
    for (const range of plainRanges(m[0], m.index)) {
      const [from, to] = range;
      while (r < ranges.length && ranges[r]![1] <= from) r++;
      const value = ranges[r];
      if (value && value[0] <= from && value[1] >= to) continue;
      const same = own.has(from) || value?.[0] === from;   // the same `-p`, without a value or with one
      if (!same || hasValue(text, from + 2, to)) out.push(range);
    }
  }
  return out;
}
/** Does another `-p…` start in this part of the text? */
function hasValue(text: string, from: number, to: number): boolean {
  const at = text.slice(from, to + 1).search(/-p[^ \t;|&]/);
  return at >= 0 && from + at < to;
}
const PLAIN_CLIENT = /\b(?:mysql|mysqldump|mysqladmin|mysqlimport|mysqlshow|mysqlcheck|mariadb|mariadb-dump|mariadb-admin)\b/;
/**
 * One line read as #5731 did, its first 2,000 characters: words and separators as they are written, whatever quotes they
 * are in, and a value up to the next space or separator outside its own quotes.
 */
function plainRanges(line: string, offset: number): Range[] {
  const s = line.slice(0, 2_000), out: Range[] = [];
  if (!PLAIN_CLIENT.test(s)) return out;
  const ends = (c: string) => c === " " || c === "\t" || c === ";" || c === "|" || c === "&";
  let i = 0, client = false;
  while (i < s.length) {
    const c = s[i]!;
    if (ends(c)) { if (c !== " " && c !== "\t") client = false; i++; continue; }
    let j = i;
    if (client && s.startsWith("-p", i) && i + 2 < s.length && !/[\s;|&]/.test(s[i + 2]!)) {
      let quote = "";
      for (j = i + 2; j < s.length; j++) {
        const v = s[j]!;
        if (quote ? v === quote[quote.length - 1] : ends(v)) { if (!quote) break; quote = ""; }
        else if (v === "\\" && quote !== "'") j++;
        else if (!quote) { if (v === "$" && s[j + 1] === "'") { quote = "$'"; j++; } else if (v === "'" || v === '"') quote = v; }
      }
      out.push([offset + i, offset + Math.min(j, s.length)]);
    } else {
      while (j < s.length && !ends(s[j]!)) j++;
      if (!client && PLAIN_CLIENT.test(s.slice(i, j))) client = true;
    }
    i = j;
  }
  return out;
}

/** The same for a command given as a list of its words (`["mysql", "-pS3cret"]`), whose words are masked one by one. */
export function maskMysqlWords(words: readonly unknown[]): readonly unknown[] {
  if (!words.some(w => typeof w === "string" && w.length > 2 && w.startsWith("-p"))) return words;
  const cmd = newCommand();
  return words.map(w => {
    if (typeof w !== "string") return w;
    if (cmd.client && w.length > 2 && w.startsWith("-p") && !ownOption(cmd, w.slice(2))) return "-p[REDACTED]";
    read(cmd, w);
    return w;
  });
}
