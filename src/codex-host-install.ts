import { constants } from "node:fs";
import { access, readlink, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter, dirname, isAbsolute, join, resolve } from "node:path";
import { AUDITED_VERSION } from "./cli-audited.js";
import { shellQuote } from "./backend/types.js";
import { findExecutableIn } from "./backend-availability.js";

const NPM_ENTRY = "/lib/node_modules/@openai/codex/bin/codex.js";
const envPath = (env: NodeJS.ProcessEnv): string[] => (env.PATH ?? "").split(delimiter).filter(isAbsolute);
const standaloneDirs = (env: NodeJS.ProcessEnv, home: string): string[] =>
  [...new Set([env.CODEX_INSTALL_DIR, join(home, ".local", "bin")])].filter((dir): dir is string => !!dir && isAbsolute(dir) && !dir.includes(delimiter));

interface StandaloneCodex {
  binary: string;
  home: string;
  release: string;
}

export async function standaloneCodex(binary: string): Promise<StandaloneCodex | null> {
  if (process.platform === "win32" || !isAbsolute(binary) || dirname(binary).includes(delimiter)) return null;
  try {
    const link = resolve(dirname(binary), await readlink(binary));
    const match = /^(.+)\/packages\/standalone\/current\/(?:bin\/)?codex$/.exec(link);
    if (!match || !(await stat(binary)).isFile()) return null;
    await access(binary, constants.X_OK);
    const root = await realpath(join(match[1]!, "packages", "standalone", "releases"));
    const release = await realpath(binary);
    if (release.startsWith(root + "/")) return { binary, home: match[1]!, release };
  } catch { /* A foreign, incomplete or broken launcher is never selected. */ }
  return null;
}

export async function findStandaloneCodex(env = process.env, home = homedir()): ReturnType<typeof standaloneCodex> {
  for (const dir of standaloneDirs(env, home)) {
    const found = await standaloneCodex(join(dir, "codex"));
    if (found) return found;
  }
  return null;
}

export async function codexNpmCopy(binary: string): Promise<{ prefix: string; entry: string } | null> {
  const entry = await realpath(binary).catch(() => null);
  if (!entry?.endsWith(NPM_ENTRY)) return null;
  const prefix = entry.slice(0, -NPM_ENTRY.length) || "/";
  const bin = join(prefix, "bin");
  if (bin.includes(delimiter) || await realpath(dirname(binary)).catch(() => null) !== bin) return null;
  return { prefix, entry };
}

export async function otherCodexCopy(binary: string, extra: string | null = null, env = process.env, home = homedir()): Promise<boolean> {
  const active = await realpath(binary).catch(() => null);
  if (!active) return false;
  const candidates = new Set([...envPath(env), ...standaloneDirs(env, home), join(home, ".npm-global", "bin")].map(dir => join(dir, "codex")));
  if (extra) candidates.add(extra);
  candidates.delete(binary);
  return (await Promise.all([...candidates].map(async path => {
    try {
      if (!(await stat(path)).isFile()) return false;
      await access(path, constants.X_OK);
      return await realpath(path) !== active;
    } catch { return false; }
  }))).includes(true);
}

export async function retireCodexNpm(binary: string, remaining: StandaloneCodex, env = process.env): Promise<string | null> {
  const copy = await codexNpmCopy(binary);
  if (!copy) return null;
  const bin = join(copy.prefix, "bin");
  const npm = await findExecutableIn("npm", [bin, ...envPath(env)]);
  if (!npm) return null;
  return `[ -x ${shellQuote(remaining.binary)} ] && [ ${shellQuote(remaining.binary)} -ef ${shellQuote(remaining.release)} ] && [ ${shellQuote(binary)} -ef ${shellQuote(copy.entry)} ] && PATH=${shellQuote(bin)}:"$PATH" ${shellQuote(npm)} --prefix ${shellQuote(copy.prefix)} --global uninstall --ignore-scripts @openai/codex`;
}

export function standaloneCodexUpdate(install: StandaloneCodex, version: string): string | null {
  if (!AUDITED_VERSION.test(version)) return null;
  const bin = dirname(install.binary);
  const script = [
    "set -eu",
    `[ ${shellQuote(install.binary)} -ef ${shellQuote(install.release)} ]`,
    'scratch=$(mktemp -d "${TMPDIR:-/tmp}/agend-codex-update.XXXXXXXX")',
    `trap 'rm -rf "$scratch"' EXIT`,
    'curl -fsSL https://chatgpt.com/codex/install.sh -o "$scratch/install.sh"',
    // Profile edits, if attempted by the vendor script, land only in the disposable home.
    `HOME="$scratch" ZDOTDIR="$scratch" XDG_CONFIG_HOME="$scratch" CODEX_HOME=${shellQuote(install.home)} CODEX_INSTALL_DIR=${shellQuote(bin)} PATH=${shellQuote(bin)}:"$PATH" CODEX_NON_INTERACTIVE=1 CODEX_INSTALL_DAEMON_ONLY=0 CODEX_INSTALL_DEFER_SELECTION=0 sh "$scratch/install.sh" --release ${version}`,
  ].join("\n");
  return `sh -c ${shellQuote(script)}`;
}
