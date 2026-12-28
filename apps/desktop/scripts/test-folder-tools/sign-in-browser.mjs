// The test folder's sign-in and the person's browser (S-481): what may be opened, where, and with which environment.
//
// The folder's scripts run Claude Code with the folder's own APPDATA, LOCALAPPDATA, TEMP and TMP, so that everything
// Claude Code writes stays in the folder. A browser that Claude Code starts inherits them too, keeps its own data in
// the folder, and then stands in the way of deleting it. So the sign-in script names a program of ours in BROWSER
// (open-sign-in.cmd, which starts open-sign-in.mjs). Claude Code hands that program its sign-in address, measured for
// Claude Code 2.1.355 on Windows, and the program opens the person's browser with the person's own folders, from a
// working folder that is not the test folder: a program whose working folder is the test folder keeps it from being
// deleted, whatever its variables say.
//
// This file only offers the decisions to others and never acts by being loaded:
//   - `acceptedAddress`: is this one of Claude's sign-in addresses, and nothing else?
//   - `browserEnvironment`: the environment for the browser, or null when the person's own folders are not known.
//   - `startOf`: the one program to start, with its arguments, environment and working folder, or null.
//   - `openSignIn`: starts it, with the `spawn` it is given. open-sign-in.mjs does nothing but call this.
// The names it sorts are the ones env.cmd sets. make-test-folder.mjs, which writes env.cmd, asks `unclassified` and
// makes no folder while a name is in none of the three lists below: a list kept by hand elsewhere would drift.
import { realpathSync } from "node:fs";
import { win32 } from "node:path";

/** The hosts Claude Code signs in at. `claude.com` is the one measured (S-481, Claude Code 2.1.355). */
export const SIGN_IN_HOSTS = ["claude.com", "claude.ai", "platform.claude.com", "console.anthropic.com"];
/** What env.cmd changes and the browser must get back as the person had it. */
export const RESTORED = ["APPDATA", "LOCALAPPDATA", "TEMP", "TMP"];
/** What env.cmd adds for AgEnD, the app and Claude Code, and the sign-in script's own BROWSER: none of the browser's business. */
export const REMOVED = ["AGEND_HOME", "CLAUDE_CONFIG_DIR", "DISABLE_AUTOUPDATER", "AGEND_DESKTOP_CONFIG", "BROWSER"];
/**
 * What env.cmd sets and the browser keeps as the folder has it. All but two are the person's own values written out
 * again. PATH and PATHEXT are the folder's short ones: the person's PATH is not kept, because a PATH may hold
 * quotation marks, and cmd would then run what follows an `&` in it. A browser that starts fresh has the short PATH.
 */
export const LEFT = ["PATH", "PATHEXT", "ComSpec", "SystemRoot", "SystemDrive", "windir", "USERPROFILE", "USERNAME", "ProgramFiles", "ProgramFiles(x86)", "ProgramW6432", "ProgramData"];
/** The name under which env.cmd keeps the person's own value of one of the RESTORED names, before it changes it. */
export const keptAs = name => `AGEND_PERSON_${name}`;
const KEPT_PREFIX = "AGEND_PERSON_";
const upper = name => String(name).toUpperCase();
const among = (list, name) => list.some(known => upper(known) === upper(name));

/** The names of `names` that are in none of the three lists. Windows compares the names of variables without case. */
export function unclassified(names) {
  return names.filter(name => !upper(name).startsWith(KEPT_PREFIX) && !among(RESTORED, name) && !among(REMOVED, name) && !among(LEFT, name));
}

/**
 * The one address to open, or null. `args`: what the program was given, without Node and the script.
 * Exactly one argument; printable ASCII with no space, no quotation mark and no backslash; https; no user name,
 * password or port; a host from the list; and the address parser's own text for it equal to the argument, letter for
 * letter, so that what is handed on is what was checked and a browser cannot read another host out of it.
 * Nothing here throws and nothing is printed: an address that cannot be parsed is simply not accepted.
 */
export function acceptedAddress(args) {
  try {
    if (!Array.isArray(args) || args.length !== 1) return null;
    const [given] = args;
    if (typeof given !== "string" || given.length > 2000 || !/^[\x21-\x7e]+$/.test(given) || /["\\]/.test(given)) return null;
    const parsed = new URL(given);
    if (parsed.protocol !== "https:" || parsed.username !== "" || parsed.password !== "" || parsed.port !== "") return null;
    if (!SIGN_IN_HOSTS.includes(parsed.hostname) || parsed.href !== given) return null;
    return given;
  } catch { return null; }
}

/** A full Windows path: a drive with a backslash after it, or a share. `\x` names no drive, and is not one. */
const full = path => typeof path === "string" && !/["\0]/.test(path) && /^(?:[A-Za-z]:[\\/]|\\\\[^\\/?.][^\\/]*[\\/][^\\/])/.test(path);
/** Where the file system itself says a path is: links and junctions followed, short names written out. It throws when it cannot say. */
const realPlace = path => realpathSync.native(path);
const written = path => win32.resolve(path).toLowerCase();
const under = (outer, inner) => inner === outer || inner.startsWith(outer.endsWith("\\") ? outer : `${outer}\\`);
/**
 * `inner` is `outer` or lies inside it, by how either is written OR by where either really is: a junction elsewhere
 * that leads into the folder is inside it, and so is the folder under its short name. Throws when a place cannot be
 * resolved, which every caller here takes as a refusal.
 */
const within = (outer, inner, real) => {
  const outers = [written(outer), written(real(outer))], inners = [written(inner), written(real(inner))];
  return outers.some(a => inners.some(b => under(a, b)));
};

/**
 * The environment the browser is started with: `env` (Claude Code's, which is the folder's) with the person's own
 * four folders put back and the names of ours taken out. Null when one of the four was not kept, is no full path,
 * cannot be resolved, or is the test folder or inside it: then the person's own folders are not known, and nothing is
 * opened. `real` is the file system's own word for where a path is; a test gives a stand-in.
 */
export function browserEnvironment(env, folder, real = realPlace) {
  try {
    if (!full(folder)) return null;
    const entries = Object.entries(env).filter(([, value]) => typeof value === "string");
    const valueOf = name => { const found = entries.find(([known]) => upper(known) === upper(name)); return found ? found[1] : ""; };
    const own = {};
    for (const name of RESTORED) {
      const kept = valueOf(keptAs(name));
      if (!full(kept) || within(folder, kept, real)) return null;
      own[name] = kept;
    }
    const out = {};
    for (const [name, value] of entries) {
      if (upper(name).startsWith(KEPT_PREFIX) || among(REMOVED, name)) continue;
      const restored = RESTORED.find(known => upper(known) === upper(name));
      out[name] = restored ? own[restored] : value;
    }
    for (const name of RESTORED) if (!Object.keys(out).some(known => upper(known) === name)) out[name] = own[name];
    return out;
  } catch { return null; }
}

/**
 * What to start for `args`, or null: `{ program, args, options }` for `spawn`. Windows only.
 * The way Windows itself opens an address, and the way Claude Code was seen to do it: rundll32.exe by its full path,
 * with no shell. Its working folder is Windows' own folder, never the caller's: Claude Code is started from the test
 * folder, and a browser that kept that as its working folder would keep the test folder from being deleted.
 */
export function startOf(args, env, folder, platform, real = realPlace) {
  try {
    const address = acceptedAddress(args);
    const browserEnv = address === null || platform !== "win32" ? null : browserEnvironment(env, folder, real);
    if (address === null || browserEnv === null) return null;
    const system = Object.entries(browserEnv).find(([name]) => upper(name) === "SYSTEMROOT")?.[1] ?? "";
    if (!full(system) || within(folder, system, real)) return null;
    // The address is one item of the argument list. Node puts an item into quotation marks only when it holds a
    // space, a tab or a quotation mark, and `acceptedAddress` allows none of them: THAT is what keeps the address
    // one argument, so it is asked once more here, beside the list. Do not loosen one without the other.
    if (/[\s"]/.test(address)) return null;
    return { program: win32.join(system, "System32", "rundll32.exe"), args: ["url.dll,FileProtocolHandler", address], options: { env: browserEnv, cwd: system, shell: false, stdio: "ignore", detached: true } };
  } catch { return null; }
}

/** Starts what `startOf` says, with the `spawn` it is given, and returns the started child; null when nothing is to be started. */
export function openSignIn(args, env, folder, platform, { spawn, real = realPlace }) {
  const start = startOf(args, env, folder, platform, real);
  return start === null ? null : spawn(start.program, start.args, start.options);
}

/**
 * Of `paths` (files or folders inside a test folder), those that look like a browser's own data. The Windows run
 * lists what is new in the folder after a sign-in and asks this; a made-up list shows that it can find one.
 */
export function browserTraces(paths) {
  return paths.filter(path => /(^|[\\/])(Microsoft[\\/]Edge|Google[\\/]Chrome|Chromium|Mozilla|BraveSoftware|Opera Software|Vivaldi|User Data|Crashpad)([\\/]|$)/i.test(path));
}
