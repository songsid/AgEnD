/**
 * What the first page shows about this PC. Looking only: nothing is installed, changed or started, and no AI tool
 * is run to ask its version. WSL is asked through `wsl.exe --list --verbose`, which starts no Linux system.
 */
import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir, release, version } from "node:os";
import { dirname, join } from "node:path";
import { chooseBrowser } from "./agent-browser/browser-path.js";
import type { ShellConfig } from "./config.js";
import { parseWslList, type PcFacts } from "./install-choice.js";

/** Whether a program of this name is in one of these folders, as a file Windows (or any system) would run. */
export function findProgram(name: string, folders: readonly string[], exists: (path: string) => boolean, platform: NodeJS.Platform): boolean {
  const names = platform === "win32" ? [`${name}.cmd`, `${name}.exe`, `${name}.bat`, name] : [name];
  return folders.some(folder => folder !== "" && names.some(file => exists(join(folder, file))));
}

/** The folders a program would be found in: PATH, and where npm puts a person's own installs on Windows. */
export function programFolders(env: Readonly<Record<string, string | undefined>>, platform: NodeJS.Platform): string[] {
  // By the named system's own separator, not this one's: a Windows PATH holds a colon in every folder.
  const path = (env.PATH ?? env.Path ?? "").split(platform === "win32" ? ";" : ":").filter(folder => folder !== "");
  const appData = platform === "win32" ? env.APPDATA : undefined;
  return appData ? [...path, join(appData, "npm")] : path;
}

function wslList(): Promise<{ installed: boolean; distros: Array<{ name: string; version: number }> }> {
  return new Promise(resolve => {
    execFile("wsl.exe", ["--list", "--verbose"], { encoding: "buffer", timeout: 8000, windowsHide: true }, (error, stdout) => {
      // `wsl.exe` writes UTF-16; read as that when every second byte is a NUL.
      const bytes = Buffer.isBuffer(stdout) ? stdout : Buffer.alloc(0);
      const text = bytes.length > 1 && bytes[1] === 0 ? bytes.toString("utf16le") : bytes.toString("utf8");
      const distros = parseWslList(text);
      const missing = error !== null && (error as NodeJS.ErrnoException).code === "ENOENT";
      resolve({ installed: !missing && (error === null || distros.length > 0), distros });
    });
  });
}

export async function inspectPc(config: ShellConfig): Promise<PcFacts> {
  const env = process.env, platform = process.platform;
  let agendVersion: string | null = null;
  const entry = config.runtime.entry;
  if (entry !== undefined) {
    try {
      const pkg: unknown = JSON.parse(readFileSync(join(dirname(dirname(entry)), "package.json"), "utf-8"));
      const found = typeof pkg === "object" && pkg !== null ? (pkg as { version?: unknown }).version : undefined;
      if (typeof found === "string" && existsSync(entry)) agendVersion = found;
    } catch { /* not there, or not a package */ }
  }
  const folders = programFolders(env, platform);
  return {
    system: `${version()} (${release()})`,
    wsl: platform === "win32" ? await wslList() : { installed: false, distros: [] },
    chrome: chooseBrowser({ platform, env, homedir: homedir(), exists: existsSync }, config.agentBrowser?.chromium) !== null,
    agendVersion,
    codex: findProgram("codex", folders, existsSync, platform),
    claude: findProgram("claude", folders, existsSync, platform),
  };
}
