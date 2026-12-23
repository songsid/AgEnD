/**
 * The first page: where AgEnD runs on this PC. On Windows the person chooses between Windows itself and WSL before
 * anything is started or looked at; the choice is kept in the app's own folder and can be changed.
 *
 * Everything here is words, parsing and one small file, so that it can be tested without a window or a Windows.
 */
import { join } from "node:path";
import type { Strings } from "./strings.js";

export type InstallWhere = "windows" | "wsl";

/** What was found on this PC. Facts only: nothing is installed, changed or started to find them. */
export interface PcFacts {
  /** The system's own name and version, e.g. "Windows 11 Pro (10.0.26100)". */
  system: string;
  /** WSL: not installed, or the Linux systems it has, each with its WSL version (1 or 2). */
  wsl: { installed: boolean; distros: Array<{ name: string; version: number }> };
  chrome: boolean;
  /** AgEnD as the app's configuration names it: its version, or null when it is not there. */
  agendVersion: string | null;
  codex: boolean;
  claude: boolean;
}

const CHOICE_FILE = "install-choice.json";

export interface ChoiceFiles {
  readFile(path: string): string;
  writeFile(path: string, text: string): void;
}

/** The saved choice, or null when there is none or the file is not one this app wrote. */
export function readChoice(dataDir: string, files: Pick<ChoiceFiles, "readFile">): InstallWhere | null {
  try {
    const parsed: unknown = JSON.parse(files.readFile(join(dataDir, CHOICE_FILE)));
    const where = typeof parsed === "object" && parsed !== null ? (parsed as { where?: unknown }).where : undefined;
    return where === "windows" || where === "wsl" ? where : null;
  } catch {
    return null;
  }
}

export function writeChoice(dataDir: string, where: InstallWhere, files: Pick<ChoiceFiles, "writeFile">): void {
  files.writeFile(join(dataDir, CHOICE_FILE), `${JSON.stringify({ where }, null, 2)}\n`);
}

/**
 * The Linux systems `wsl.exe --list --verbose` names. That program writes UTF-16, so its text arrives with a NUL
 * after every character when read as bytes: those are dropped first. The header line and the `*` before the default
 * system are not names.
 */
export function parseWslList(output: string): Array<{ name: string; version: number }> {
  const found: Array<{ name: string; version: number }> = [];
  for (const raw of output.replace(/\0/g, "").split(/\r?\n/)) {
    const line = raw.replace(/^\uFEFF/, "").trim().replace(/^\*\s*/, "");
    const match = /^(\S+)\s+\S+\s+([12])$/.exec(line);
    if (match && match[1]!.toUpperCase() !== "NAME") found.push({ name: match[1]!, version: Number(match[2]) });
  }
  return found;
}

export interface SetupView {
  title: string;
  intro: string;
  options: Array<{ where: InstallWhere; name: string; text: string; button: string; chosen: boolean }>;
  pcTitle: string;
  /** One line per thing looked for: what it is, and what was found. */
  pc: Array<{ what: string; found: string }>;
  /** Shown once WSL is chosen: this version only shows what it would do. */
  wslNote: string;
  wslSteps: string[];
  /** The bar's button that opens this page again. */
  openText: string;
}

export function setupView(facts: PcFacts, chosen: InstallWhere | null, strings: Strings): SetupView {
  const words = strings.setup;
  const yesNo = (found: boolean): string => (found ? words.found : words.notFound);
  const wsl2 = facts.wsl.distros.filter(distro => distro.version === 2).map(distro => distro.name);
  const wslFound = !facts.wsl.installed ? words.wslNotInstalled : wsl2.length > 0 ? words.wslInstalledWith.replace("{systems}", wsl2.join(", ")) : words.wslInstalledEmpty;
  return {
    title: words.title,
    intro: words.intro,
    options: [
      { where: "windows", name: words.windowsName, text: words.windowsText, button: words.useWindows, chosen: chosen === "windows" },
      { where: "wsl", name: words.wslName, text: words.wslText, button: words.useWsl, chosen: chosen === "wsl" },
    ],
    pcTitle: words.pcTitle,
    pc: [
      { what: words.pcSystem, found: facts.system },
      { what: words.pcWsl, found: wslFound },
      { what: words.pcChrome, found: yesNo(facts.chrome) },
      { what: words.pcAgend, found: facts.agendVersion === null ? words.notFound : words.foundVersion.replace("{version}", facts.agendVersion) },
      { what: "Codex", found: yesNo(facts.codex) },
      { what: "Claude", found: yesNo(facts.claude) },
    ],
    wslNote: chosen === "wsl" ? words.wslNote : "",
    wslSteps: chosen === "wsl" ? [...words.wslSteps] : [],
    openText: words.open,
  };
}
