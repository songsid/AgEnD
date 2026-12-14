/** Model ids are all the token ledger has. Never count an unknown model in a catch-all pool. */
export function agyModelPool(id: string): string | null {
  const argon = /^(?:gemini[\s_-]*\d+(?:\.\d+)?[\s_-]*)?argon(?:$|[\s_-])/i.test(id) ? agyArgonPool(id) : null;
  if (argon) return argon;
  if (/^gemini(?:$|[\s_-])/i.test(id)) return "Gemini";
  if (/^(claude|gpt|3p)(?:$|[\s_-])/i.test(id)) return "Claude & others";
  return null;
}

/** "Gemini 4 Argon", "GEMINI 4 ARGON", "gemini-4-argon-high" → "Gemini 4 Argon"; any other Argon → "Argon"; else null. */
export function agyArgonPool(text: string | undefined): string | null {
  if (!text || !/argon/i.test(text)) return null;
  const version = /gemini[\s_-]*(\d+(?:\.\d+)?)[\s_-]*argon/i.exec(text);
  return version ? `Gemini ${version[1]} Argon` : "Argon";
}
