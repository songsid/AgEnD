import { createHmac, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";

// Process-local only. Spreads retain the check, JSON carries neither identity nor digest.
const key = randomBytes(32);
export const loginCurrent = Symbol("loginCurrent");
const fingerprint = (bytes: Buffer) => createHmac("sha256", key).update(bytes).digest();

export function bindLogin(file: string, bytes: Buffer): () => boolean {
  const initial = fingerprint(bytes);
  return () => {
    try { return initial.equals(fingerprint(readFileSync(file))); }
    catch { return false; }
  };
}

export function currentReading(row: { [loginCurrent]?: () => boolean }): boolean {
  return row[loginCurrent]?.() ?? true;
}
