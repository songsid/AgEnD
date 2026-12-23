/**
 * The app's own data folder, when the settings name one (`dataDir` in the file `AGEND_DESKTOP_CONFIG` names).
 *
 * Electron decides where an app keeps its data from the system's own answer for the person's profile, not from the
 * `APPDATA` variable: on Windows a changed `APPDATA` moves nothing. So a test folder that must hold everything names
 * the folder outright, and it is set here, before the app is ready and before it asks for its single-instance lock,
 * which is kept in that folder too. Synchronous and CommonJS, like the entry point that calls it.
 *
 * The settings file is read here ONCE, and that reading is what the rest of the app uses (`settingsReadAtLaunch`).
 * A named file that cannot be read, or is not JSON, stops the app before it takes any lock: it never falls back to the
 * default folder, where another running copy could answer for it, and it writes nothing anywhere.
 */
import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { isAbsolute, join, normalize } from "node:path";

/** The one reading of the named settings file: its text, for whoever loads the settings later. Null when none is named. */
let readAtLaunch: string | null = null;
export function settingsReadAtLaunch(): string | null {
  return readAtLaunch;
}

/** The folder the settings name, made ready; null when they name none. Throws, in this app's own words, when the settings cannot be read or the folder cannot be used. */
export function configuredDataDir(env: Readonly<Record<string, string | undefined>>): string | null {
  const file = env.AGEND_DESKTOP_CONFIG;
  readAtLaunch = null;
  if (file === undefined || file === "") return null;
  let text: string;
  try {
    text = readFileSync(file, "utf-8");
  } catch {
    throw new Error("the settings file that AGEND_DESKTOP_CONFIG names cannot be read");
  }
  let dir: unknown;
  try {
    const raw: unknown = JSON.parse(text);
    dir = typeof raw === "object" && raw !== null ? (raw as { dataDir?: unknown }).dataDir : undefined;
  } catch {
    throw new Error("the settings file that AGEND_DESKTOP_CONFIG names is not JSON");
  }
  readAtLaunch = text;
  if (dir === undefined) return null;
  if (typeof dir !== "string" || !isAbsolute(dir) || normalize(dir) !== dir) throw new Error("the data folder in the settings must be an absolute, normalised path");
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    // A file of this run's own: a new name, made only if nothing has it, and only that file is removed again. A file
    // a person keeps in this folder is never opened, emptied or deleted, whatever it is called.
    const probe = join(dir, `.agend-can-write-${process.pid}-${randomBytes(8).toString("hex")}`);
    writeFileSync(probe, "", { flag: "wx" });
    rmSync(probe);
  } catch {
    throw new Error("the data folder in the settings cannot be used");
  }
  return dir;
}

/** Points the app at that folder for everything it keeps. Call before the app is ready. */
export function useConfiguredDataDir(app: { setPath(name: "userData" | "sessionData", path: string): void }, env: Readonly<Record<string, string | undefined>>): string | null {
  const dir = configuredDataDir(env);
  if (dir !== null) {
    app.setPath("userData", dir);
    app.setPath("sessionData", dir);
  }
  return dir;
}
