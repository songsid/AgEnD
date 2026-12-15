/** Target-local only. Enrollment is the only place an install root can be trusted.
 * A service restart reads the high-water mark, never the launcher's current version
 * as a replacement for lost state. Each enrollment owns a separate private file. */
import { randomUUID } from "node:crypto";
import { accessSync, constants, lstatSync, mkdirSync, readFileSync, realpathSync, rmdirSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { atomicWriteFileSync } from "./atomic-write.js";
import type { LinuxBackend } from "./linux-runtime-inventory.js";

interface Pin {
  file: string;
  root: string;
  identity: string;
  owner: number;
  suffix: string;
  initial: string;
}
export interface Launcher {
  backend: LinuxBackend;
  executable: string;
  launcher?: string;
  pin?: Pin;
}

function version(text: string) {
  if (typeof text !== "string" || text.length > 96 || !/^(?:0|[1-9]\d*)(?:\.(?:0|[1-9]\d*)){2}$/.test(text))
    return;
  return text.split(".").map(BigInt);
}

function compare(a: string, b: string) {
  const x = version(a), y = version(b);
  if (!x || !y) throw Error("invalid-version");
  for (let i = 0; i < x.length; i++) {
    if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1;
  }
  return 0;
}

function layout(backend: LinuxBackend, path: string) {
  const parts = backend === "claude-code" ? /^(.*\/claude\/versions)\/([^/]+)$/.exec(path)
    : /^(.*\/packages\/standalone\/releases)\/([^/]+)(\/(?:bin\/)?codex)$/.exec(path);
  if (parts && version(parts[2])) return { root: parts[1], release: parts[2], suffix: parts[3] ?? "" };
}

function trusted(path: string, directory: boolean) {
  const st = lstatSync(path, { bigint: true });
  const uid = Number(st.uid);
  if (!isAbsolute(path) || realpathSync.native(path) !== path ||
      !(directory ? st.isDirectory() : st.isFile()) ||
      (uid !== 0 && uid !== process.getuid?.()) || (st.mode & 0o022n)) throw Error("unsafe-cli");
  accessSync(path, constants.X_OK);
  return { uid, identity: [st.dev, st.ino, st.uid, st.mode].join(":") };
}

function privateFolder(folder: string) {
  const st = lstatSync(folder);
  if (!isAbsolute(folder) || !st.isDirectory() || realpathSync.native(folder) !== folder ||
      st.uid !== process.getuid?.() || (st.mode & 0o077)) throw Error("unsafe-pin");
}

function checkTarget(pin: Pin, target: string) {
  if (trusted(pin.root, true).identity !== pin.identity || trusted(target, false).uid !== pin.owner)
    throw Error("unsafe-cli");
  for (let dir = dirname(target); dir !== pin.root; dir = dirname(dir)) {
    if (dir === "/") throw Error("unsafe-cli");
    trusted(dir, true);
  }
}

export function enrollLauncher(backend: LinuxBackend, launcher: string, folder: string): Omit<Launcher, "backend"> {
  if (!isAbsolute(launcher)) throw Error("unsafe-cli");
  const executable = realpathSync.native(launcher);
  const { uid } = trusted(executable, false);
  const match = layout(backend, executable);
  if (!match || launcher === executable) return { launcher, executable };
  privateFolder(folder);
  const pin = { file: join(folder, "launcher-" + randomUUID() + ".json"), root: match.root,
    identity: trusted(match.root, true).identity, owner: uid, suffix: match.suffix, initial: match.release };
  checkTarget(pin, executable);
  atomicWriteFileSync(pin.file, JSON.stringify({ version: match.release }), { mode: 0o600 });
  return { launcher, executable, pin };
}

function current(pin: Pin) {
  privateFolder(dirname(pin.file));
  const st = lstatSync(pin.file);
  if (!st.isFile() || st.nlink !== 1 || st.uid !== process.getuid?.() || (st.mode & 0o077) || st.size > 1024)
    throw Error("unsafe-pin");
  const value = JSON.parse(readFileSync(pin.file, "utf8")).version;
  if (compare(value, pin.initial) < 0) throw Error("invalid-pin");
  return value as string;
}

function advance(pin: Pin, from: string, to: string, launcher: string, target: string) {
  const lock = pin.file + ".lock";
  mkdirSync(lock, { mode: 0o700 });
  try {
    // Replace the version and the most recent audit note in a single rename.
    atomicWriteFileSync(pin.file, JSON.stringify({ version: to, lastUpdate: { from, to, at: Date.now() } }), {
      mode: 0o600,
      beforeRename() {
        if (current(pin) !== from || realpathSync.native(launcher) !== target) throw Error("stale-pin");
        checkTarget(pin, target);
      },
    });
  } finally { rmdirSync(lock); }
}

/** Only the pre-probe step can advance a pin. The caller owns a per-probe
 * copy of the account, so rechecks cannot swap the binary under that probe. */
export function launcherIssue(account: Launcher, phase: "probe" | "recheck" | "doctor" = "recheck") {
  const { launcher, pin } = account;
  try {
    if (pin) {
      if (!launcher || !isAbsolute(launcher)) return "rebind-required";
      const target = realpathSync.native(launcher);
      const match = layout(account.backend, target);
      if (!match || match.root !== pin.root || match.suffix !== pin.suffix)
        return "rebind-required:outside-root";
      checkTarget(pin, target);
      const previous = current(pin);
      const delta = compare(match.release, previous);
      if (delta < 0) return "rebind-required:downgrade";
      if (phase === "doctor") return;
      if (phase === "recheck" && (delta || target !== account.executable)) return "rebind-required";
      if (delta > 0) advance(pin, previous, match.release, launcher, target);
      account.executable = target;
      return;
    }
    if (launcher !== undefined && (!isAbsolute(launcher) || realpathSync.native(launcher) !== account.executable))
      return "rebind-required";
  } catch { return "rebind-required"; }
  try { trusted(account.executable, false); } catch { return "cli-unavailable"; }
}
