/**
 * The app's own data folder, when the settings name one (`dataDir` in the file `AGEND_DESKTOP_CONFIG` names).
 *
 * Electron decides where an app keeps its data from the system's own answer for the person's profile, not from the
 * `APPDATA` variable: on Windows a changed `APPDATA` moves nothing. So a test folder that must hold everything names
 * the folder outright, and it is set here, before the app is ready and before it asks for its single-instance lock,
 * which is kept in that folder too. Synchronous and CommonJS, like the entry point that calls it.
 */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { isAbsolute, join, normalize } from "node:path";

/** The folder the settings name, made ready; null when they name none. Throws, in this app's own words, when it is named and cannot be used. */
export function configuredDataDir(env: Readonly<Record<string, string | undefined>>): string | null {
  const file = env.AGEND_DESKTOP_CONFIG;
  if (file === undefined || file === "") return null;
  let dir: unknown;
  try {
    const raw: unknown = JSON.parse(readFileSync(file, "utf-8"));
    dir = typeof raw === "object" && raw !== null ? (raw as { dataDir?: unknown }).dataDir : undefined;
  } catch {
    return null;                    // a settings file that cannot be read is reported where the settings are loaded
  }
  if (dir === undefined) return null;
  if (typeof dir !== "string" || !isAbsolute(dir) || normalize(dir) !== dir) throw new Error("the data folder in the settings must be an absolute, normalised path");
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const probe = join(dir, ".can-write");
    writeFileSync(probe, "");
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
