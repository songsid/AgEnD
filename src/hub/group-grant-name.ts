// A leaf (no imports): the Hub's catalog and the Fleet's owner summaries both show an AD group by its CN (M-4183 S-324).
/** Presentation only: AD group DNs normally start with CN. Never use this label as identity or rewrite it.
 * Decode RFC 4514 character/UTF-8 octet escapes in that leading value; preserve plain/unsupported labels.
 * This deliberately is not a DN validator or a BER hexstring decoder.
 */
export function groupGrantName(label: string): string {
  const first = /^cn=((?:\\(?:[0-9a-f]{2}|[ "#+,;<=>\\])|[^\\,+;"<>])*)(?:[,+]|$)/i.exec(label)?.[1];
  if (!first || first.startsWith("#")) return label;
  try {
    const name = first.replace(/\\((?:[0-9a-f]{2})(?:\\[0-9a-f]{2})*)|\\([ "#+,;<=>\\])/gi, (_, hex: string | undefined, char: string) =>
      hex ? new TextDecoder("utf-8", { fatal: true }).decode(Buffer.from(hex.replaceAll("\\", ""), "hex")) : char);
    return name && !/[\u0000-\u001f\u007f]/.test(name) ? name : label;
  } catch { return label; }
}
