/** The mask as #5731 had it, unchanged: the one in use may never show what this one hides (M-5341). */
const MYSQL_CLIENT_IN_LINE = /\b(?:mysql|mysqldump|mysqladmin|mysqlimport|mysqlshow|mysqlcheck|mariadb|mariadb-dump|mariadb-admin)\b/;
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
    if (!inMysqlCmd && MYSQL_CLIENT_IN_LINE.test(token)) inMysqlCmd = true;
    out += token;
    i = j;
  }
  return changed ? out + tail : line;
}

export function maskAsBefore(text: string): string {
  return text.replace(/[^\r\n]+/g, maskMysqlLine);
}
