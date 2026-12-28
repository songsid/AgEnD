/**
 * Paths and file modes for unit tests that run on every system (S-500). The app takes a path as its own system writes it, so a test that names one with "/" says
 * something about Linux and macOS only: on Windows the same line is refused for its form, and a test that expects a refusal passes for the wrong reason.
 */
import assert from "node:assert/strict";
import { statSync } from "node:fs";

/** `/a/b` as this system writes it: itself, or `C:\a\b` on Windows. */
export const here = (path: string): string => (process.platform === "win32" ? `C:${path.replaceAll("/", "\\")}` : path);
/** The same inside a JSON text, with its quotation marks. */
export const hereJson = (path: string): string => JSON.stringify(here(path));
/** A file's mode keeps other users out on Linux and macOS only. Windows has no such mode to read back, so nothing is claimed there. */
export function assertMode(path: string, mode: number): void {
  if (process.platform !== "win32") assert.equal(statSync(path).mode & 0o777, mode, path);
}
