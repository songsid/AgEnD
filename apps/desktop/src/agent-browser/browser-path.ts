/**
 * Which browser an agent gets, and where its profile may live.
 *
 * The browser is the Chrome already installed on this computer, run with a profile folder of our own. Not Edge: on a
 * work PC Edge can sign a fresh profile in with the person's Windows account by itself. Where there is no Chrome,
 * the fallback is a pinned Chromium whose path the configuration names.
 *
 * The profile is never the person's: a folder inside any Chrome, Chromium or Edge profile location of this person
 * is refused, whoever asked for it.
 */
import { isAbsolute, join, normalize, relative, sep } from "node:path";

export interface BrowserChoice {
  path: string;
  kind: "chrome" | "chromium";
}

export interface HostFacts {
  platform: NodeJS.Platform;
  env: Readonly<Record<string, string | undefined>>;
  homedir: string;
  exists: (path: string) => boolean;
}

/** Where an installed Chrome is found, in the order tried. */
export function chromeCandidates(host: Pick<HostFacts, "platform" | "env" | "homedir">): string[] {
  const { env } = host;
  if (host.platform === "win32") {
    return [env.PROGRAMFILES, env["PROGRAMFILES(X86)"], env.LOCALAPPDATA]
      .filter((root): root is string => typeof root === "string" && root !== "")
      .map(root => `${root}\\Google\\Chrome\\Application\\chrome.exe`);
  }
  if (host.platform === "darwin") {
    return ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", join(host.homedir, "Applications/Google Chrome.app/Contents/MacOS/Google Chrome")];
  }
  return ["/usr/bin/google-chrome-stable", "/usr/bin/google-chrome", "/opt/google/chrome/chrome"];
}

/**
 * The installed Chrome, else the configured Chromium, else null. `pinnedChromium` is an absolute path from the
 * shell's configuration; it is used only when no Chrome is installed.
 */
export function chooseBrowser(host: HostFacts, pinnedChromium?: string): BrowserChoice | null {
  for (const path of chromeCandidates(host)) if (host.exists(path)) return { path, kind: "chrome" };
  if (pinnedChromium !== undefined && isAbsolute(pinnedChromium) && host.exists(pinnedChromium)) return { path: pinnedChromium, kind: "chromium" };
  return null;
}

/** The profile locations of the person's own browsers on this system. */
export function personalProfileRoots(host: Pick<HostFacts, "platform" | "env" | "homedir">): string[] {
  const home = host.homedir;
  if (host.platform === "win32") {
    const local = host.env.LOCALAPPDATA ?? `${home}\\AppData\\Local`;
    return ["Google\\Chrome", "Google\\Chrome Beta", "Google\\Chrome SxS", "Chromium", "Microsoft\\Edge", "BraveSoftware\\Brave-Browser"].map(name => `${local}\\${name}\\User Data`);
  }
  if (host.platform === "darwin") {
    return ["Google/Chrome", "Google/Chrome Beta", "Google/Chrome Canary", "Chromium", "Microsoft Edge", "BraveSoftware/Brave-Browser"].map(name => join(home, "Library/Application Support", name));
  }
  const config = host.env.XDG_CONFIG_HOME !== undefined && host.env.XDG_CONFIG_HOME !== "" ? host.env.XDG_CONFIG_HOME : join(home, ".config");
  return ["google-chrome", "google-chrome-beta", "google-chrome-unstable", "chromium", "microsoft-edge", "BraveSoftware/Brave-Browser"].map(name => join(config, name))
    .concat([join(home, "snap/chromium/common/chromium"), join(home, ".var/app/com.google.Chrome/config/google-chrome"), join(home, ".var/app/org.chromium.Chromium/config/chromium")]);
}

/** A name an agent's folder can safely be made from: no path separators, no dots-only names, nothing surprising. */
export function isAgentName(name: unknown): name is string {
  return typeof name === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(name) && !name.includes("..");
}

/**
 * The profile folder of one agent's browser, under the shell's own data folder. Throws when the name is not a plain
 * name, or when the result would be one of the person's own browser profiles or inside one (a data folder that was
 * pointed there by mistake or on purpose).
 */
export function agentProfileDir(dataDir: string, agent: string, host: Pick<HostFacts, "platform" | "env" | "homedir">): string {
  if (!isAgentName(agent)) throw new Error("not an agent name");
  if (!isAbsolute(dataDir) || normalize(dataDir) !== dataDir) throw new Error("the data folder must be an absolute, normalised path");
  const profile = join(dataDir, agent, "profile");
  const fold = (path: string): string => (host.platform === "win32" || host.platform === "darwin" ? path.toLowerCase() : path);
  for (const root of personalProfileRoots(host)) {
    const within = relative(fold(root), fold(profile));
    // Inside the person's profile location, equal to it, or a parent of it.
    const inside = within === "" || (!within.startsWith(`..${sep}`) && within !== ".." && !isAbsolute(within));
    const parent = relative(fold(profile), fold(root));
    const contains = parent === "" || (!parent.startsWith(`..${sep}`) && parent !== ".." && !isAbsolute(parent));
    if (inside || contains) throw new Error("an agent's browser profile cannot be one of the person's own browser profiles");
  }
  return profile;
}
