/** The workspace requests --no-renames and standard prefixes. Both header names therefore describe the same path. */
export function workspaceDiffPath(section) {
  const end = section.indexOf("\n");
  const header = end < 0 ? section : section.slice(0, end);
  if (!header.startsWith("diff --git ")) return null;
  const pair = header.slice("diff --git ".length);
  const middle = (pair.length - 1) / 2;
  if (!Number.isInteger(middle) || pair[middle] !== " ") return null;
  const first = pair.slice(0, middle);
  const second = pair.slice(middle + 1);
  if (first.startsWith("a/") && second === "b/" + first.slice(2)) return first.slice(2);
  if (!first.startsWith('"a/') || !first.endsWith('"') || second !== '"b/' + first.slice(3)) return null;

  // Git C-quotes UTF-8 bytes as octal and quotes ASCII controls, double quotes and backslashes.
  const escapes = { a: "\x07", b: "\b", t: "\t", n: "\n", v: "\v", f: "\f", r: "\r", '"': '"', "\\": "\\" };
  return first.slice(3, -1).replace(/(?:\\[0-3][0-7]{2})+|\\([abtnvfr"\\])/g, (match, named) => {
    if (named) return escapes[named];
    const bytes = new Uint8Array(match.length / 4);
    for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(match.slice(4 * i + 1, 4 * i + 4), 8);
    return new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes);
  });
}
