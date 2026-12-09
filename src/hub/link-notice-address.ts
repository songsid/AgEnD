/**
 * M-4308: a fixed-link Notice's address line, only when there is an address to show. The controls always answer with
 * the origin they checked, but the handlers read it untyped: a missing or blank one drops the line (never
 * "Hub address: changed to ."), and the rest of the Notice still posts.
 */
export function noticeAddress(key: string, origin: unknown): { key: string; args: string[] }[] {
  return typeof origin === "string" && origin.trim() !== "" ? [{ key, args: [origin] }] : [];
}
