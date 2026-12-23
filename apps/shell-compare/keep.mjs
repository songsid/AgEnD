// S-449: what the comparison may keep. Results are written to a work folder first; only cleaned copies reach the folder
// that is uploaded. A file that cannot be read or cleaned is not kept at all.
import { copyFileSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** A cleaner for text: the web token, and anything shaped like a sign-in code (src/auth/one-time-code.ts: A-Z and 2-7), with or without its dash. */
export function cleaner(token) {
  return text => (token.length >= 8 ? text.replaceAll(token, "[removed]") : text).replace(/(?<![A-Za-z0-9])[A-Z2-7]{4}-?[A-Z2-7]{4}(?![A-Za-z0-9])/g, "[code]");
}
/** The same for a JSON value: keys and strings are cleaned, numbers are left alone, so that a measurement cannot be spoiled. */
export function cleanValue(value, clean) {
  if (typeof value === "string") return clean(value);
  if (Array.isArray(value)) return value.map(entry => cleanValue(entry, clean));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, entry]) => [clean(key), cleanValue(entry, clean)]));
  return value;
}
/** Copies the results from `work` to `out`, cleaned. Returns the names it could not keep. */
export function keepResults(work, out, clean) {
  mkdirSync(out, { recursive: true });
  const refused = [];
  for (const name of readdirSync(work)) {
    try {
      if (name.endsWith(".png")) copyFileSync(join(work, name), join(out, name));
      else if (name.endsWith(".json")) writeFileSync(join(out, name), JSON.stringify(cleanValue(JSON.parse(readFileSync(join(work, name), "utf8")), clean), null, 2));
      else if (name.endsWith(".log")) writeFileSync(join(out, name), clean(readFileSync(join(work, name), "utf8")));
      else refused.push(name);
    } catch { refused.push(name); rmSync(join(out, name), { force: true }); }
  }
  return refused;
}
