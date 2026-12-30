/** M-5866: turning the storing of full IP addresses on or off, as the Hub host's Settings ask for it. No Hub imports. */
/** The body a change is asked with, exactly. */
export function parseAuditAddresses(input: unknown): { on: boolean; revision: number } {
  const b = input && typeof input === "object" && !Array.isArray(input) ? input as Record<string, unknown> : {};
  if (Object.keys(b).length !== 2 || typeof b.on !== "boolean" || !Number.isSafeInteger(b.revision) || (b.revision as number) < 1) throw new Error("invalid");
  return { on: b.on, revision: b.revision as number };
}
