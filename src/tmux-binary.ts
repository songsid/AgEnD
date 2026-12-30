/**
 * M-2457 (docs/design/bundled-tmux.md §5): which tmux AgEnD runs, on which socket, with which environment — one
 * place for every call site. Always AgEnD's own tmux (C-4 turned it on; there is no switch back to PATH's):
 *  - the binary is `AGEND_TMUX_BIN` (an absolute path to an executable file; anything else is refused with what to do),
 *    else the bundled tmux this package's postinstall verified (its receipt, launcher/tmux-bundle.cjs), copied once to
 *    `<AGEND_HOME>/tmux/<version>-<sha12>/` so the server never runs from a package an update replaces. There is no
 *    PATH fallback: a missing or unverified bundle refuses with the fix.
 *  - the socket is `agend` for the real home (never the default socket), the isolated name with `-b` for any other home
 *    (the isolated name itself is 2.3's: a legacy server, tmux-legacy.ts);
 *  - the environment puts the bundled terminfo first (TERMINFO_DIRS), says the terminal has true colour, and never
 *    passes a caller's $TMUX / $TMUX_PANE to a tmux client.
 */
import { createHash, randomBytes } from "node:crypto";
import { accessSync, chmodSync, constants, cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { getAgendHome, getTmuxSocketName, isDefaultAgendHome } from "./paths.js";

export const TMUX_BIN_ENV = "AGEND_TMUX_BIN";
/** The real home's socket once the bundled tmux is on: AgEnD's own, never tmux's default. */
export const BUNDLED_TMUX_SOCKET = "agend";

/**
 * S-1502: why the bundled tmux can't be used: installed beside AgEnD, not inside it (npm without -g); not installed at
 * all; installed but never checked (the install step did not run); or no longer the file that was checked.
 */
export type TmuxMissing = "beside" | "absent" | "unchecked" | "changed";
/** Both languages are here, not in locale.ts: the tmux helper process imports this module and must stay small. */
const MISSING_TEXT: Record<"en" | "zh-TW", Record<TmuxMissing | "override", string>> = {
  en: {
    beside: "AgEnD's bundled tmux is installed beside AgEnD, not inside it, so AgEnD can't use it. npm does this when AgEnD is installed without -g. Install AgEnD globally: ",
    absent: "AgEnD's bundled tmux isn't installed. Either optional packages were left out (--omit=optional), or your npm registry doesn't have it. Reinstall AgEnD: ",
    unchecked: "AgEnD's install step didn't run, so its bundled tmux was never checked. npm 12 skips install scripts unless they are allowed. Reinstall AgEnD: ",
    changed: "AgEnD's bundled tmux has changed since it was checked. Reinstall AgEnD: ",
    override: `Or set ${TMUX_BIN_ENV} to the absolute path of a tmux 3.6a or newer.`,
  },
  "zh-TW": {
    beside: "AgEnD 內建的 tmux 裝在 AgEnD 旁邊，不在它裡面，所以 AgEnD 無法使用。不加 -g 安裝時，npm 就會這樣放。請改用全域安裝：",
    absent: "AgEnD 內建的 tmux 沒有安裝。可能是安裝時略過了選用套件（--omit=optional），或你的 npm registry 沒有它。請重新安裝 AgEnD：",
    unchecked: "AgEnD 的安裝步驟沒有執行，所以內建的 tmux 從未檢查過。npm 12 會略過未獲允許的安裝腳本。請重新安裝 AgEnD：",
    changed: "AgEnD 內建的 tmux 在檢查之後有變動。請重新安裝 AgEnD：",
    override: `也可以把 ${TMUX_BIN_ENV} 設成 tmux 3.6a 或更新版本的絕對路徑。`,
  },
};
/** The command ends its line, so it can be copied whole. */
const missingText = (why: TmuxMissing, install: string, locale: "en" | "zh-TW") =>
  `${MISSING_TEXT[locale][why]}${install}\n${MISSING_TEXT[locale].override}`;

export class TmuxUnavailableError extends Error {
  constructor(message: string, private readonly missing: { why: TmuxMissing; install: string } | null = null) {
    super(message); this.name = "TmuxUnavailableError";
  }
  static missing(why: TmuxMissing, install: string): TmuxUnavailableError {
    return new TmuxUnavailableError(missingText(why, install, "en"), { why, install });
  }
  /** What to show a person, in their language (only the "bundled tmux can't be used" texts are translated). */
  textIn(locale: "en" | "zh-TW"): string {
    return this.missing ? missingText(this.missing.why, this.missing.install, locale) : this.message;
  }
}

export interface TmuxResolution {
  /** What to execute: always an absolute path. */
  binary: string;
  /** The bundled terminfo directory, when the binary is the bundle. */
  terminfo: string | null;
  source: "override" | "bundled";
  /** The bundle's tmux release ("3.8"), when known. */
  version: string | null;
}

interface Bundle {
  RECEIPT: string;
  tmuxCandidate(pkgDir: string, pin: { name: string }): { exists: boolean };
  pinnedTmux(manifest: unknown, host: { id: string }): { name: string; version: string } | null;
  readReceipt(pkgDir: string, pin: { version: string } | null): { tmuxPath: string; tmux: string; sha256: string; size: number } | null;
}

/** Seams for tests: where the package lives, the host, the home. Production passes none. */
export interface TmuxResolveDeps {
  env?: NodeJS.ProcessEnv;
  packageDir?: string;
  hostId?: string;
  agendHome?: string;
  /** Test seam: invoked after staging and verifying tmp, before publishing tmp to dest. */
  onStaged?: () => void;
}

const HERE = dirname(fileURLToPath(import.meta.url));
/** src/ (tsx) and dist/ (built) both sit one level under the package root. */
const PACKAGE_DIR = join(HERE, "..");
const sha256File = (file: string) => createHash("sha256").update(readFileSync(file)).digest("hex");

let cache: { key: string; value: TmuxResolution } | null = null;
/** Tests: forget the cached answers. */
export function resetTmuxResolution(): void { cache = null; confWritten = null; }

/** Which tmux to run. Cached per (override, home): a launch never re-copies. */
export function resolveTmux(deps: TmuxResolveDeps = {}): TmuxResolution {
  const env = deps.env ?? process.env;
  const home = deps.agendHome ?? getAgendHome();
  const key = JSON.stringify([env[TMUX_BIN_ENV] ?? null, home, deps.packageDir ?? null, deps.hostId ?? null]);
  if (cache && cache.key === key) return cache.value;
  const value = env[TMUX_BIN_ENV] !== undefined ? overrideBinary(env[TMUX_BIN_ENV]!) : bundledBinary(deps, home);
  cache = { key, value };
  return value;
}

function overrideBinary(raw: string): TmuxResolution {
  const path = raw.trim();
  const refuse = (why: string) => new TmuxUnavailableError(`${TMUX_BIN_ENV}=${JSON.stringify(raw)} ${why}. Set it to the absolute path of a tmux 3.6a or newer, or unset it to use AgEnD's bundled tmux.`);
  if (!path || !isAbsolute(path)) throw refuse("is not an absolute path");
  let file = false;
  try { file = statSync(path).isFile(); } catch { /* checked below */ }
  if (!file) throw refuse("is not a file");
  try { accessSync(path, constants.X_OK); } catch { throw refuse("is not executable"); }
  return { binary: path, terminfo: null, source: "override", version: null };
}

/** No receipt this start can trust: which of the four reasons it is. Only for the words; nothing is run from here. */
function whyMissing(req: NodeJS.Require, bundle: Bundle, pkgDir: string, pin: { name: string; version: string }): TmuxMissing {
  if (!bundle.tmuxCandidate(pkgDir, pin).exists) {
    const { installedBeside } = req("./launcher/runtime-platform.cjs") as { installedBeside(dir: string, pin: { name: string; version: string }): boolean };
    return installedBeside(pkgDir, pin) ? "beside" : "absent";
  }
  return existsSync(join(pkgDir, bundle.RECEIPT)) ? "changed" : "unchecked";
}

function bundledBinary(deps: TmuxResolveDeps, home: string): TmuxResolution {
  const pkgDir = deps.packageDir ?? PACKAGE_DIR;
  const req = createRequire(join(pkgDir, "package.json"));
  const bundle = req("./launcher/tmux-bundle.cjs") as Bundle;
  const hostId = deps.hostId ?? `${process.platform}-${process.arch}`;
  let manifest: { version?: unknown } | null = null;
  try { manifest = JSON.parse(readFileSync(join(pkgDir, "package.json"), "utf8")); } catch { /* refused below */ }
  // This version by name: without it, a beta's repair command would install the stable release.
  const version = typeof manifest?.version === "string" ? `@${manifest.version}` : "";
  const install = (req("./launcher/npm-allow-scripts.cjs") as { installCommand(spec: string): string }).installCommand(`@songsid/agend${version}`);
  const reinstall = `Reinstall AgEnD (${install}), or set ${TMUX_BIN_ENV} to a tmux 3.6a or newer.`;
  const pin = bundle.pinnedTmux(manifest, { id: hostId });
  if (!pin) throw new TmuxUnavailableError(`This release has no bundled tmux for ${hostId}. ${reinstall}`);
  const receipt = bundle.readReceipt(pkgDir, pin);
  if (!receipt) throw TmuxUnavailableError.missing(whyMissing(req, bundle, pkgDir, pin), install);
  const pkgTmuxDir = dirname(dirname(receipt.tmuxPath));
  const dest = join(home, "tmux", `${receipt.tmux}-${receipt.sha256.slice(0, 12)}`);
  const bin = join(dest, "bin", "tmux");
  const hasTerminfo = existsSync(join(pkgTmuxDir, "share", "terminfo"));
  const verifiedDest = (): boolean => {
    try {
      return existsSync(bin)
        && statSync(bin).size === receipt.size
        && sha256File(bin) === receipt.sha256
        && (!hasTerminfo || existsSync(join(dest, "share", "terminfo")));
    } catch { return false; }
  };
  // The copy is trusted only when its bytes are the receipt's.
  if (!verifiedDest()) {
    const tmp = `${dest}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
    mkdirSync(join(tmp, "bin"), { recursive: true });
    try {
      cpSync(receipt.tmuxPath, join(tmp, "bin", "tmux"));
      chmodSync(join(tmp, "bin", "tmux"), 0o755);
      if (existsSync(join(pkgTmuxDir, "share", "terminfo"))) cpSync(join(pkgTmuxDir, "share", "terminfo"), join(tmp, "share", "terminfo"), { recursive: true });
      if (sha256File(join(tmp, "bin", "tmux")) !== receipt.sha256) {
        throw new TmuxUnavailableError(`AgEnD's bundled tmux changed while it was being copied to ${dest}. ${reinstall}`);
      }
      deps.onStaged?.();
      mkdirSync(dirname(dest), { recursive: true });
      try {
        renameSync(tmp, dest);
      } catch (err) {
        const code = (err as NodeJS.ErrnoException)?.code;
        if (code === "EEXIST" || code === "ENOTEMPTY" || code === "EPERM" || code === "ENOTDIR") {
          // A concurrent first copy won the rename: re-verify dest against the receipt and use it without touching dest.
          if (verifiedDest()) return { binary: bin, terminfo: join(dest, "share", "terminfo"), source: "bundled", version: receipt.tmux };
          // Stale or corrupt leftover at dest: move it aside atomically, retry rename, and re-verify if another writer won.
          const stale = `${dest}.stale.${process.pid}.${randomBytes(6).toString("hex")}`;
          try { renameSync(dest, stale); } catch { /* another writer may have moved or replaced dest */ }
          try {
            renameSync(tmp, dest);
          } catch (err2) {
            const code2 = (err2 as NodeJS.ErrnoException)?.code;
            if ((code2 === "EEXIST" || code2 === "ENOTEMPTY" || code2 === "EPERM") && verifiedDest()) {
              return { binary: bin, terminfo: join(dest, "share", "terminfo"), source: "bundled", version: receipt.tmux };
            }
            throw err2;
          } finally {
            try { rmSync(stale, { recursive: true, force: true }); } catch { /* best effort */ }
          }
        } else {
          throw err;
        }
      }
    } finally {
      try { rmSync(tmp, { recursive: true, force: true }); } catch { /* moved to dest or best effort */ }
    }
  }
  return { binary: bin, terminfo: join(dest, "share", "terminfo"), source: "bundled", version: receipt.tmux };
}

/** The tmux to execute (see resolveTmux). */
export function tmuxBinary(deps?: TmuxResolveDeps): string {
  return resolveTmux(deps).binary;
}

/**
 * The -L socket: the real home's is `agend` (never tmux's default socket); any other home's is its hashed name with
 * `-b` (`agend-<hash6>-b`), never the hashed name itself — that one is 2.3's (the system tmux), and a 2.3 server that
 * survived the upgrade there is a legacy server, migrated window by window (tmux-legacy.ts), not a server of ours.
 */
export function tmuxSocket(): string {
  return socketFor(isDefaultAgendHome(), getTmuxSocketName());
}

/** The socket rule, pure: `agend` for the real home, `<isolated>-b` otherwise (`isolated` = getTmuxSocketName()). */
export function socketFor(realHome: boolean, isolated: string | null): string {
  if (realHome) return BUNDLED_TMUX_SOCKET;
  // Another home without its own name would share the real home's live server: never.
  if (!isolated) throw new TmuxUnavailableError("This AgEnD home has no tmux socket of its own, and AgEnD will not use the real home's.");
  return `${isolated}-b`;
}

/** 2.3's socket for this home, where a surviving 2.3 server holds its windows: null (tmux's default) for the real home. */
export function legacyTmuxSocket(): string | null {
  return isDefaultAgendHome() ? null : getTmuxSocketName();
}

/**
 * Whether `agend attach` runs inside THIS fleet's tmux (then it switches the client instead of attaching): only a
 * $TMUX whose socket (its first field, a path) is this fleet's — the user's own tmux on another socket is not
 * "inside", and attaching from it is an ordinary (nested) attach.
 */
export function insideFleetTmux(tmuxVar: string | undefined, socket: string | null): boolean {
  if (!tmuxVar) return false;
  const path = tmuxVar.split(",")[0] ?? "";
  return socket !== null && path.slice(path.lastIndexOf("/") + 1) === socket;
}

/** AgEnD's own tmux configuration (§4): the bundled tmux reads this file, never the user's ~/.tmux.conf. */
export const AGEND_TMUX_CONF = [
  "# AgEnD's tmux configuration (M-2457). AgEnD's bundled tmux reads only this file; your ~/.tmux.conf is untouched.",
  'set -g default-terminal "tmux-256color"',
  'set -as terminal-features ",*:RGB"',
  "",
].join("\n");

let confWritten: string | null = null;
/** The -f config arguments: `-f <AGEND_HOME>/tmux/agend-tmux.conf` (written when missing). */
export function tmuxConfArgs(home: string = getAgendHome()): string[] {
  const file = join(home, "tmux", "agend-tmux.conf");
  if (confWritten !== file) {
    let current: string | null = null;
    try { current = readFileSync(file, "utf8"); } catch { /* written below */ }
    if (current !== AGEND_TMUX_CONF) {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(`${file}.${process.pid}.tmp`, AGEND_TMUX_CONF);
      renameSync(`${file}.${process.pid}.tmp`, file);
    }
    confWritten = file;
  }
  return ["-f", file];
}

/** `args` with this fleet's -L socket and AgEnD's -f config in front. */
export function tmuxArgs(args: readonly string[]): string[] {
  return ["-L", tmuxSocket(), ...tmuxConfArgs(), ...args];
}

/**
 * The environment a tmux client runs with: the bundled terminfo first in TERMINFO_DIRS, COLORTERM=truecolor, and no
 * $TMUX / $TMUX_PANE (a client must never read another server's from its caller).
 */
export function tmuxEnv(base: NodeJS.ProcessEnv = process.env, deps?: TmuxResolveDeps): NodeJS.ProcessEnv {
  const r = resolveTmux({ ...deps, env: deps?.env ?? base });
  const out: NodeJS.ProcessEnv = { ...base };
  delete out.TMUX;
  delete out.TMUX_PANE;
  if (r.terminfo) out.TERMINFO_DIRS = r.terminfo + (base.TERMINFO_DIRS ? `:${base.TERMINFO_DIRS}` : ":/usr/share/terminfo:/lib/terminfo:/usr/lib/terminfo");
  out.COLORTERM = "truecolor";
  // Panes inherit the server's environment: a script inside one reaches this server with this binary (a system tmux
  // client may not speak the bundled server's protocol).
  out.AGEND_TMUX = r.binary;
  return out;
}

/** For spreading into a child's options: `{ env }` with the bundled tmux's environment. */
export function tmuxEnvOption(): { env: NodeJS.ProcessEnv } {
  return { env: tmuxEnv() };
}
