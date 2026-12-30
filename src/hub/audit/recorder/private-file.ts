import { closeSync, openSync } from "node:fs";
import { dirname, join } from "node:path";
import { ensurePrivateDirectory, privatePath } from "../../private-files.js";

/** The recorder's own files: owner-only from the first byte, in a private folder of the Hub's. */
export function privateRecordFile(home: string, file: string): string {
  ensurePrivateDirectory(home, dirname(file).replaceAll("\\", "/"));
  try { closeSync(openSync(join(home, file), "wx", 0o600)); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
  return privatePath(home, file);
}
