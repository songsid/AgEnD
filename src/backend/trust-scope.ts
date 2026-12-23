/**
 * M-5301 (decision e836a515): a folder trust that would take in the person's whole home folder is theirs to answer, never
 * AgEnD's. That is the home folder itself, any folder above it (`/home`, `/`), and any path AgEnD cannot judge.
 */
import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { posix, win32 } from "node:path";

const WINDOWS = /^[A-Za-z]:[\\/]/;
const real = (path: string): string => { try { return realpathSync(path); } catch { return path; } };

/** `path` as a CLI's trust screen shows it; null when the screen did not show one AgEnD can read. */
export function trustCoversHome(path: string | null, home: string = homedir()): boolean {
  if (path === null) return true;
  const windows = WINDOWS.test(path), api = windows ? win32 : posix;
  if (!api.isAbsolute(path) || WINDOWS.test(home) !== windows) return true;
  // Windows and macOS compare names without case by default; a false match only means a person is asked.
  const fold = windows || process.platform === "darwin" ? (p: string) => p.toLowerCase() : (p: string) => p;
  // A link to the home folder, or a home folder that is itself a link, is the same folder.
  return [path, real(path)].some(at => [home, real(home)].some(house => {
    const down = api.relative(fold(at), fold(house));
    return down === "" || (down !== ".." && !down.startsWith(`..${api.sep}`) && !api.isAbsolute(down));
  }));
}

/**
 * The same question for a pane on a Windows computer AgEnD only reaches over the network. Its home folder is not known here
 * and its disk cannot be read, so the path alone decides: a drive's root, `C:\Users`, and a profile folder right under it.
 * A profile kept anywhere else is not recognised.
 */
export function trustCoversWindowsProfile(path: string | null): boolean {
  if (path === null || !WINDOWS.test(path)) return true;
  const [top, ...below] = win32.normalize(path).slice(3).split("\\").filter(Boolean);
  return top === undefined || (top.toLowerCase() === "users" && below.length <= 1);
}
